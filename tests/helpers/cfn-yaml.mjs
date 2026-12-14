// Minimal, dependency-free parser for the YAML subset used by infra/cfn.yaml.
//
// Supported:
// - block maps (`key: value`, `key:` followed by a nested block) with plain keys
// - block sequences (`- item`, `- key: value` starting a map inside the sequence)
// - plain scalars (true/false -> boolean, null/~ -> null, integers -> number, else string)
// - single-quoted ('' escapes a quote) and double-quoted (\" \\ \n \t \/) scalars
// - full-line comments and blank lines
//
// Anything else (tabs, `!` tags, flow `{}`/`[]`, block scalars `|`/`>`, anchors,
// aliases, inline comments, directives, multi-line scalars, duplicate keys) throws
// a CfnYamlError naming the line, so the tests fail loudly instead of misreading.
import { readFileSync } from 'node:fs';

export class CfnYamlError extends Error {
  constructor(message, lineNo) {
    super(lineNo ? `cfn-yaml line ${lineNo}: ${message}` : `cfn-yaml: ${message}`);
    this.name = 'CfnYamlError';
    this.lineNo = lineNo;
  }
}

// Plain key (no spaces, no leading quote/indicator) followed by `:` and then a space or EOL.
const KEY_RE = /^([^\s'"#!&*{}[\],|>%@`-][^\s]*?):(?: +(.*))?$/;

function tokenize(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const lineNo = i + 1;
    if (raw.includes('\t')) throw new CfnYamlError('tab characters are not supported', lineNo);
    const content = raw.trim();
    if (content === '' || content.startsWith('#')) return;
    if (content === '---' || content === '...' || content.startsWith('%')) {
      throw new CfnYamlError(`unsupported document marker or directive "${content}"`, lineNo);
    }
    lines.push({ indent: raw.length - raw.trimStart().length, content, lineNo });
  });
  return lines;
}

function isSeqItem(content) {
  return content === '-' || content.startsWith('- ');
}

function parseScalar(src, lineNo) {
  const s = src.trim();
  if (s === '') return null;
  const first = s[0];

  if (first === "'") {
    let out = '';
    let i = 1;
    for (;;) {
      if (i >= s.length) throw new CfnYamlError('unterminated single-quoted string', lineNo);
      if (s[i] === "'") {
        if (s[i + 1] === "'") { out += "'"; i += 2; continue; }
        break;
      }
      out += s[i++];
    }
    if (i !== s.length - 1) throw new CfnYamlError('unexpected text after single-quoted string', lineNo);
    return out;
  }

  if (first === '"') {
    const escapes = { '"': '"', '\\': '\\', n: '\n', t: '\t', '/': '/' };
    let out = '';
    let i = 1;
    for (;;) {
      if (i >= s.length) throw new CfnYamlError('unterminated double-quoted string', lineNo);
      const c = s[i];
      if (c === '"') break;
      if (c === '\\') {
        const e = s[i + 1];
        if (!(e in escapes)) throw new CfnYamlError(`unsupported escape "\\${e ?? ''}"`, lineNo);
        out += escapes[e];
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    if (i !== s.length - 1) throw new CfnYamlError('unexpected text after double-quoted string', lineNo);
    return out;
  }

  if (first === '!') throw new CfnYamlError(`short-form tags are not supported ("${s}")`, lineNo);
  if (first === '{' || first === '[') throw new CfnYamlError('flow collections are not supported', lineNo);
  if (first === '|' || first === '>') throw new CfnYamlError('block scalars are not supported', lineNo);
  if (first === '&' || first === '*') throw new CfnYamlError('anchors and aliases are not supported', lineNo);
  if ('@`%'.includes(first)) throw new CfnYamlError(`reserved indicator "${first}"`, lineNo);
  if (s === '-' || s.startsWith('- ')) throw new CfnYamlError('sequence item not allowed here', lineNo);
  if (s.includes(' #')) throw new CfnYamlError('inline comments are not supported', lineNo);
  if (s.includes(': ') || s.endsWith(':')) throw new CfnYamlError(`ambiguous plain scalar "${s}"`, lineNo);

  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?(0|[1-9]\d*)$/.test(s)) return Number(s);
  return s;
}

class Parser {
  constructor(lines) {
    this.lines = lines;
    this.pos = 0;
  }

  peek() {
    return this.lines[this.pos];
  }

  // Parse the block that starts at the current line, whose indent is `indent`.
  parseBlock(indent) {
    const line = this.peek();
    return isSeqItem(line.content) ? this.parseSeq(indent) : this.parseMap(indent);
  }

  // Value that follows `key:` with nothing after the colon.
  parseNestedValue(parentIndent) {
    const next = this.peek();
    if (!next || next.indent < parentIndent) return null;
    if (next.indent === parentIndent) {
      // YAML allows a sequence at the same indent as its parent key.
      return isSeqItem(next.content) ? this.parseSeq(parentIndent) : null;
    }
    return this.parseBlock(next.indent);
  }

  parseMap(indent) {
    const out = {};
    for (;;) {
      const line = this.peek();
      if (!line || line.indent < indent) return out;
      if (line.indent > indent) throw new CfnYamlError('unexpected indentation', line.lineNo);
      if (isSeqItem(line.content)) {
        // A sequence at the same indent as a map key is handled by parseNestedValue;
        // reaching it here means it does not belong to any key.
        throw new CfnYamlError('sequence item where a map key was expected', line.lineNo);
      }
      const m = KEY_RE.exec(line.content);
      if (!m) throw new CfnYamlError(`expected "key: value", got "${line.content}"`, line.lineNo);
      const [, key, rest] = m;
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new CfnYamlError(`duplicate key "${key}"`, line.lineNo);
      }
      this.pos++;
      if (rest === undefined || rest.trim() === '') {
        out[key] = this.parseNestedValue(indent);
      } else {
        out[key] = parseScalar(rest, line.lineNo);
        this.expectNoDeeper(indent, line.lineNo);
      }
    }
  }

  parseSeq(indent) {
    const out = [];
    for (;;) {
      const line = this.peek();
      if (!line || line.indent < indent) return out;
      if (line.indent > indent) throw new CfnYamlError('unexpected indentation', line.lineNo);
      if (!isSeqItem(line.content)) return out; // back to the parent map (same-indent sequence)
      const rest = line.content === '-' ? '' : line.content.slice(2).trimStart();
      if (rest === '') {
        this.pos++;
        const next = this.peek();
        if (!next || next.indent <= indent) throw new CfnYamlError('empty sequence item', line.lineNo);
        out.push(this.parseBlock(next.indent));
      } else if (KEY_RE.test(rest) || isSeqItem(rest)) {
        // `- key: value` or `- - x`: rewrite the line as a block starting after "- ".
        const itemIndent = line.indent + (line.content.length - rest.length);
        this.lines[this.pos] = { indent: itemIndent, content: rest, lineNo: line.lineNo };
        out.push(this.parseBlock(itemIndent));
      } else {
        this.pos++;
        out.push(parseScalar(rest, line.lineNo));
        this.expectNoDeeper(indent, line.lineNo);
      }
    }
  }

  // After a scalar, a more-indented line would be a multi-line scalar: unsupported.
  expectNoDeeper(indent, lineNo) {
    const next = this.peek();
    if (next && next.indent > indent) {
      throw new CfnYamlError(`unexpected indented line after scalar on line ${lineNo}`, next.lineNo);
    }
  }
}

// Parse YAML text into plain JS values. Throws CfnYamlError on unsupported syntax.
export function parseCfnYaml(text) {
  const lines = tokenize(String(text));
  if (lines.length === 0) return null;
  if (lines[0].indent !== 0) throw new CfnYamlError('document must start at column 0', lines[0].lineNo);
  const parser = new Parser(lines);
  const doc = parser.parseBlock(0);
  const left = parser.peek();
  if (left) throw new CfnYamlError('unexpected content', left.lineNo);
  return doc;
}

// Read and parse infra/cfn.yaml (or another path/URL).
export function loadTemplate(path = new URL('../../infra/cfn.yaml', import.meta.url)) {
  return parseCfnYaml(readFileSync(path, 'utf8'));
}

// Logical ID named by `{ Ref: X }`, or undefined.
export function refOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.Ref === 'string'
    ? value.Ref
    : undefined;
}

// Full path of an AWS::ApiGateway::Resource, e.g. "/tickets/{ticket_id}/comments".
// A ParentId of `Fn::GetAtt: [<RestApi>, RootResourceId]` marks the root.
export function resourcePath(resources, logicalId, seen = new Set()) {
  const res = resources[logicalId];
  if (!res || res.Type !== 'AWS::ApiGateway::Resource') {
    throw new Error(`${logicalId} is not an AWS::ApiGateway::Resource`);
  }
  if (seen.has(logicalId)) throw new Error(`resource cycle at ${logicalId}`);
  seen.add(logicalId);
  const { ParentId, PathPart } = res.Properties;
  const getAtt = ParentId && ParentId['Fn::GetAtt'];
  if (Array.isArray(getAtt) && getAtt[1] === 'RootResourceId') return `/${PathPart}`;
  const parent = refOf(ParentId);
  if (!parent) throw new Error(`${logicalId} has an unsupported ParentId`);
  return `${resourcePath(resources, parent, seen)}/${PathPart}`;
}

// Every AWS::ApiGateway::Method as { id, httpMethod, resourceId, path, props }.
export function apiMethods(template) {
  const resources = template.Resources;
  return Object.entries(resources)
    .filter(([, r]) => r.Type === 'AWS::ApiGateway::Method')
    .map(([id, r]) => {
      const resourceId = refOf(r.Properties.ResourceId);
      return {
        id,
        httpMethod: r.Properties.HttpMethod,
        resourceId,
        path: resourcePath(resources, resourceId),
        props: r.Properties,
      };
    });
}

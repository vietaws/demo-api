import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { CfnYamlError, parseCfnYaml, loadTemplate, refOf, resourcePath, apiMethods } from './helpers/cfn-yaml.mjs';
import { ENTITIES } from '../infra/lambda/entities.mjs';
import { CORS } from '../infra/lambda/lib/http.mjs';

// ---------------------------------------------------------------------------
// Parser (tests/helpers/cfn-yaml.mjs)

test('parser reads block maps, sequences, maps in sequences, and scalars', () => {
  const doc = parseCfnYaml([
    '# comment',
    'A: 1',
    'B: true',
    'C: false',
    "D: '7'",
    'E: "\'*\'"',
    "F: 'it''s'",
    'G: plain text, with - dashes',
    'Fn::Sub: arn:aws:x',
    '',
    'H:',
    '  - one',
    '  - Key: v',
    '    Other:',
    '      - x',
    '  - Fn::GetAtt:',
    '      - T',
    '      - Arn',
    'I:',
    '- same-indent',
    'J:',
    '  Nested:',
    "    k.with/dots: ''",
    'K:',
  ].join('\n'));
  assert.deepEqual(doc, {
    A: 1,
    B: true,
    C: false,
    D: '7',
    E: "'*'",
    F: "it's",
    G: 'plain text, with - dashes',
    'Fn::Sub': 'arn:aws:x',
    H: ['one', { Key: 'v', Other: ['x'] }, { 'Fn::GetAtt': ['T', 'Arn'] }],
    I: ['same-indent'],
    J: { Nested: { 'k.with/dots': '' } },
    K: null,
  });
});

test('parser rejects unsupported syntax loudly', () => {
  const bad = {
    'short tag': 'A: !Ref B',
    'flow map': 'A: {x: 1}',
    'flow seq': 'A: [1, 2]',
    tab: 'A:\n\tB: 1',
    'block scalar': 'A: |\n  text',
    'folded scalar': 'A: >\n  text',
    alias: 'A: *x',
    anchor: 'A: &x 1',
    'inline comment': 'A: b # c',
    'duplicate key': 'A: 1\nA: 2',
    'multi-line scalar': 'A: one\n  two',
    'bad indentation': 'A:\n    B: 1\n  C: 2',
    'unterminated quote': "A: 'abc",
    'text after quote': "A: 'a' b",
    'document marker': '---\nA: 1',
  };
  for (const [name, src] of Object.entries(bad)) {
    assert.throws(() => parseCfnYaml(src), CfnYamlError, name);
  }
});

// ---------------------------------------------------------------------------
// Template

const tpl = loadTemplate();
const R = tpl.Resources;
const O = tpl.Outputs;

// 'job-listings' -> 'JobListings'
const pascal = (key) => key.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const getAtt = (value) => value && value['Fn::GetAtt'];
const ofType = (type) => Object.keys(R).filter((id) => R[id].Type === type);
const asList = (v) => (Array.isArray(v) ? v : [v]);

test('template parses with Resources and Outputs', () => {
  assert.equal(String(tpl.AWSTemplateFormatVersion), '2010-09-09');
  assert.equal(typeof R, 'object');
  assert.equal(typeof O, 'object');
});

// Requirements 2.1, 2.2, 2.3
test('user pool: email username, admin-only creation, password policy', () => {
  const pool = R.UserPool;
  assert.equal(pool.Type, 'AWS::Cognito::UserPool');
  const p = pool.Properties;
  assert.deepEqual(p.UsernameAttributes, ['email']);
  assert.equal(p.AdminCreateUserConfig.AllowAdminCreateUserOnly, true);
  const pw = p.Policies.PasswordPolicy;
  assert.equal(Number(pw.MinimumLength), 8);
  assert.equal(pw.RequireUppercase, true);
  assert.equal(pw.RequireLowercase, true);
  assert.equal(pw.RequireNumbers, true);
  assert.equal(pw.RequireSymbols, false);
  assert.equal(ofType('AWS::Cognito::UserPool').length, 1);
});

// Requirements 3.1, 3.2, 3.3, 3.4
test('app client: no secret, exact auth flows, token revocation, existence errors prevented', () => {
  const client = R.UserPoolClient;
  assert.equal(client.Type, 'AWS::Cognito::UserPoolClient');
  const p = client.Properties;
  assert.equal(refOf(p.UserPoolId), 'UserPool');
  assert.equal(p.GenerateSecret, false);
  assert.deepEqual([...p.ExplicitAuthFlows].sort(), ['ALLOW_REFRESH_TOKEN_AUTH', 'ALLOW_USER_PASSWORD_AUTH']);
  assert.equal(p.EnableTokenRevocation, true);
  assert.equal(p.PreventUserExistenceErrors, 'ENABLED');
  assert.equal(ofType('AWS::Cognito::UserPoolClient').length, 1);
});

// Requirement 5.1, 6.1, 6.5
test('exactly six functions, tables, roles, and log groups', () => {
  for (const type of ['AWS::Lambda::Function', 'AWS::DynamoDB::Table', 'AWS::IAM::Role', 'AWS::Logs::LogGroup']) {
    assert.deepEqual(
      ofType(type).sort(),
      ENTITIES.map((e) => {
        const suffix = { 'AWS::Lambda::Function': 'Function', 'AWS::DynamoDB::Table': 'Table',
          'AWS::IAM::Role': 'FunctionRole', 'AWS::Logs::LogGroup': 'LogGroup' }[type];
        return `${pascal(e.key)}${suffix}`;
      }).sort(),
      type,
    );
  }
});

// Requirement 5.3
test('each table: on-demand billing, one string hash key equal to the ID field', () => {
  for (const e of ENTITIES) {
    const table = R[`${pascal(e.key)}Table`];
    const p = table.Properties;
    assert.equal(p.BillingMode, 'PAY_PER_REQUEST', e.key);
    assert.deepEqual(p.KeySchema, [{ AttributeName: e.idField, KeyType: 'HASH' }], e.key);
    assert.deepEqual(p.AttributeDefinitions, [{ AttributeName: e.idField, AttributeType: 'S' }], e.key);
    assert.equal(p.TableName['Fn::Sub'], `\${AWS::StackName}-${e.key}`, e.key);
  }
});

// Requirements 5.2, 5.4
test('each function: nodejs24.x, code from lambda/, own handler, own table and key in env', () => {
  for (const e of ENTITIES) {
    const P = pascal(e.key);
    const p = R[`${P}Function`].Properties;
    assert.equal(p.Runtime, 'nodejs24.x', e.key);
    assert.equal(p.Code, 'lambda/', e.key);
    assert.equal(p.Handler, `${e.key}.handler`, e.key);
    assert.ok(existsSync(new URL(`../infra/lambda/${e.key}.mjs`, import.meta.url)), `${e.key}.mjs exists`);
    assert.deepEqual(getAtt(p.Role), [`${P}FunctionRole`, 'Arn'], e.key);
    assert.equal(refOf(p.LoggingConfig.LogGroup), `${P}LogGroup`, e.key);
    const vars = p.Environment.Variables;
    assert.deepEqual(Object.keys(vars).sort(), ['ENTITY_KEY', 'TABLE_NAME'], e.key);
    assert.equal(refOf(vars.TABLE_NAME), `${P}Table`, e.key);
    assert.equal(vars.ENTITY_KEY, e.key);
  }
});

// Requirements 6.1, 6.2, 6.3, 6.4
test('each role: only the six DynamoDB actions on its own table, logs only on its own log group', () => {
  const DDB = ['dynamodb:DeleteItem', 'dynamodb:DescribeTable', 'dynamodb:GetItem',
    'dynamodb:PutItem', 'dynamodb:Scan', 'dynamodb:UpdateItem'];
  const LOGS = new Set(['logs:CreateLogStream', 'logs:PutLogEvents']);
  const roleUsers = new Map();
  for (const id of ofType('AWS::Lambda::Function')) {
    const role = getAtt(R[id].Properties.Role)[0];
    roleUsers.set(role, (roleUsers.get(role) || 0) + 1);
  }

  for (const e of ENTITIES) {
    const P = pascal(e.key);
    const roleId = `${P}FunctionRole`;
    const p = R[roleId].Properties;
    assert.equal(roleUsers.get(roleId), 1, `${roleId} is used by exactly one function`);
    assert.equal(p.ManagedPolicyArns, undefined, `${roleId} has no managed policies`);

    const trust = p.AssumeRolePolicyDocument.Statement;
    assert.deepEqual(trust.map((s) => [s.Effect, s.Principal.Service, s.Action]),
      [['Allow', 'lambda.amazonaws.com', 'sts:AssumeRole']], roleId);

    const statements = p.Policies.flatMap((pol) => pol.PolicyDocument.Statement);
    const ddbActions = new Set();
    for (const s of statements) {
      assert.equal(s.Effect, 'Allow', roleId);
      const actions = asList(s.Action);
      const resources = asList(s.Resource);
      assert.equal(resources.length, 1, `${roleId} statement has one resource`);
      for (const a of actions) {
        assert.ok(!a.includes('*'), `${roleId} action ${a} has no wildcard`);
        if (a.startsWith('dynamodb:')) {
          ddbActions.add(a);
          assert.deepEqual(getAtt(resources[0]), [`${P}Table`, 'Arn'], `${roleId} ${a}`);
        } else if (a.startsWith('logs:')) {
          assert.ok(LOGS.has(a), `${roleId} unexpected logs action ${a}`);
          assert.deepEqual(getAtt(resources[0]), [`${P}LogGroup`, 'Arn'], `${roleId} ${a}`);
        } else {
          assert.fail(`${roleId} has unexpected action ${a}`);
        }
      }
    }
    assert.deepEqual([...ddbActions].sort(), DDB, roleId);
  }
});

// Requirement 6.5
test('each log group: 7-day retention and the function log group name', () => {
  for (const e of ENTITIES) {
    const P = pascal(e.key);
    const p = R[`${P}LogGroup`].Properties;
    assert.equal(String(p.RetentionInDays), '7', e.key);
    assert.equal(p.LogGroupName['Fn::Sub'], `/aws/lambda/\${AWS::StackName}-${e.key}`, e.key);
    assert.equal(R[`${P}Function`].Properties.FunctionName['Fn::Sub'], `\${AWS::StackName}-${e.key}`, e.key);
  }
});

// Requirement 7.4
test('authorizer: Cognito user pool, token from the Authorization header', () => {
  assert.deepEqual(ofType('AWS::ApiGateway::Authorizer'), ['CognitoAuthorizer']);
  const p = R.CognitoAuthorizer.Properties;
  assert.equal(refOf(p.RestApiId), 'RestApi');
  assert.equal(p.Type, 'COGNITO_USER_POOLS');
  assert.equal(p.IdentitySource, 'method.request.header.Authorization');
  assert.deepEqual(p.ProviderARNs.map(getAtt), [['UserPool', 'Arn']]);
});

const methods = apiMethods(tpl);
const entityForPath = (path) =>
  ENTITIES.filter((e) => path === e.basePath || path.startsWith(`${e.basePath}/`))
    .sort((a, b) => b.basePath.length - a.basePath.length)[0];

// Requirements 7.1, 7.2
test('entity paths carry the required methods, plus the balance and comments routes', () => {
  const routes = new Set(methods.filter((m) => m.httpMethod !== 'OPTIONS').map((m) => `${m.httpMethod} ${m.path}`));
  for (const e of ENTITIES) {
    for (const m of ['GET', 'POST']) assert.ok(routes.has(`${m} ${e.basePath}`), `${m} ${e.basePath}`);
    for (const m of ['GET', 'PUT', 'DELETE']) {
      assert.ok(routes.has(`${m} ${e.basePath}/{${e.idField}}`), `${m} ${e.basePath}/{${e.idField}}`);
    }
  }
  assert.ok(routes.has('GET /time-off/balance'));
  assert.ok(routes.has('PATCH /tickets/{ticket_id}/comments'));
  assert.equal(routes.size, ENTITIES.length * 5 + 2);
});

// Requirements 7.3, 7.4
test('every non-OPTIONS method: Cognito authorizer and Lambda proxy to its entity function', () => {
  const protectedMethods = methods.filter((m) => m.httpMethod !== 'OPTIONS');
  assert.ok(protectedMethods.length > 0);
  for (const m of protectedMethods) {
    const p = m.props;
    assert.equal(refOf(p.RestApiId), 'RestApi', m.id);
    assert.equal(p.AuthorizationType, 'COGNITO_USER_POOLS', m.id);
    assert.equal(refOf(p.AuthorizerId), 'CognitoAuthorizer', m.id);
    assert.equal(p.Integration.Type, 'AWS_PROXY', m.id);
    assert.equal(p.Integration.IntegrationHttpMethod, 'POST', m.id);
    const entity = entityForPath(m.path);
    assert.ok(entity, `${m.id} path ${m.path} belongs to an entity`);
    const uri = p.Integration.Uri['Fn::Sub'];
    assert.ok(uri.includes(`\${${pascal(entity.key)}Function.Arn}`), `${m.id} targets ${entity.key}`);
    assert.ok(uri.endsWith('/invocations'), m.id);
  }
});

test('one invoke permission per function, scoped to the API execute ARN', () => {
  const perms = ofType('AWS::Lambda::Permission').map((id) => R[id].Properties);
  assert.deepEqual(perms.map((p) => refOf(p.FunctionName)).sort(),
    ENTITIES.map((e) => `${pascal(e.key)}Function`).sort());
  for (const p of perms) {
    assert.equal(p.Action, 'lambda:InvokeFunction');
    assert.equal(p.Principal, 'apigateway.amazonaws.com');
    assert.ok(p.SourceArn['Fn::Sub'].includes(':execute-api:'));
    assert.ok(p.SourceArn['Fn::Sub'].includes('${RestApi}/'));
  }
});

// The CORS values from the Lambda helper, as API Gateway static header values ('value').
const corsParams = (prefix, mapValue) =>
  Object.fromEntries(Object.entries(CORS).map(([h, v]) => [`${prefix}${h}`, mapValue(v)]));

// Requirement 8.2
test('every API resource has exactly one OPTIONS MOCK method with CORS and no authorizer', () => {
  const resourceIds = ofType('AWS::ApiGateway::Resource');
  assert.ok(resourceIds.length > 0);
  for (const rid of resourceIds) {
    const opts = methods.filter((m) => m.resourceId === rid && m.httpMethod === 'OPTIONS');
    assert.equal(opts.length, 1, `${rid} (${resourcePath(R, rid)}) has one OPTIONS method`);
    const p = opts[0].props;
    assert.equal(p.AuthorizationType, 'NONE', rid);
    assert.equal(p.AuthorizerId, undefined, rid);
    assert.equal(p.Integration.Type, 'MOCK', rid);
    assert.match(p.Integration.RequestTemplates['application/json'], /"statusCode":\s*200/, rid);

    const ir = p.Integration.IntegrationResponses.find((r) => String(r.StatusCode) === '200');
    assert.ok(ir, `${rid} integration response 200`);
    assert.deepEqual(ir.ResponseParameters, corsParams('method.response.header.', (v) => `'${v}'`), rid);

    const mr = p.MethodResponses.find((r) => String(r.StatusCode) === '200');
    assert.ok(mr, `${rid} method response 200`);
    assert.deepEqual(mr.ResponseParameters, corsParams('method.response.header.', () => true), rid);
  }
  // No OPTIONS method points at anything other than a declared resource.
  assert.equal(methods.filter((m) => m.httpMethod === 'OPTIONS').length, resourceIds.length);
});

// Requirement 8.3
test('DEFAULT_4XX and DEFAULT_5XX gateway responses carry the CORS headers', () => {
  const responses = ofType('AWS::ApiGateway::GatewayResponse').map((id) => R[id].Properties);
  assert.deepEqual(responses.map((p) => p.ResponseType).sort(), ['DEFAULT_4XX', 'DEFAULT_5XX']);
  for (const p of responses) {
    assert.equal(refOf(p.RestApiId), 'RestApi', p.ResponseType);
    assert.deepEqual(p.ResponseParameters, corsParams('gatewayresponse.header.', (v) => `'${v}'`), p.ResponseType);
  }
});

// Requirement 7.5
test('deployment depends on every method and the prod stage uses it', () => {
  const dep = R.ApiDeployment;
  assert.equal(dep.Type, 'AWS::ApiGateway::Deployment');
  const dependsOn = new Set(asList(dep.DependsOn));
  for (const m of methods) assert.ok(dependsOn.has(m.id), `ApiDeployment depends on ${m.id}`);

  assert.deepEqual(ofType('AWS::ApiGateway::Stage'), ['ProdStage']);
  const p = R.ProdStage.Properties;
  assert.equal(p.StageName, 'prod');
  assert.equal(refOf(p.RestApiId), 'RestApi');
  assert.equal(refOf(p.DeploymentId), 'ApiDeployment');
});

// Requirements 2.4, 3.5, 5.5, 7.6
test('outputs: API URL ending in /prod/, API ID, user pool, app client, region, and table names', () => {
  const expected = ['ApiUrl', 'ApiId', 'UserPoolId', 'UserPoolClientId', 'Region',
    ...ENTITIES.map((e) => `${pascal(e.key)}TableName`)];
  assert.deepEqual(Object.keys(O).sort(), [...expected].sort());

  const url = O.ApiUrl.Value['Fn::Sub'];
  assert.match(url, /^https:\/\/\$\{RestApi\}\.execute-api\.\$\{AWS::Region\}\.amazonaws\.com\/prod\/$/);
  assert.equal(refOf(O.ApiId.Value), 'RestApi');
  assert.equal(refOf(O.UserPoolId.Value), 'UserPool');
  assert.equal(refOf(O.UserPoolClientId.Value), 'UserPoolClient');
  assert.equal(refOf(O.Region.Value), 'AWS::Region');
  for (const e of ENTITIES) {
    const P = pascal(e.key);
    assert.equal(refOf(O[`${P}TableName`].Value), `${P}Table`, e.key);
  }
});

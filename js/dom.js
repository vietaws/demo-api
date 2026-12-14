// Minimal DOM helpers. All text goes in through text nodes; no HTML string parsing.

// Keys that are set as DOM properties instead of attributes.
const PROPERTY_KEYS = new Set(['value', 'checked', 'disabled', 'hidden', 'selected', 'textContent', 'className']);

/**
 * Create an element.
 * @param {string} tag
 * @param {Record<string, any>|null} [attrs]  attributes; `on: {event: fn}` adds listeners;
 *   `class` sets the class attribute; null/undefined/false values are skipped; `true` sets an empty attribute.
 * @param {...any} children  strings/numbers become text nodes; Nodes are appended; arrays are flattened;
 *   null/undefined/false are skipped.
 * @returns {HTMLElement}
 */
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'on') {
        for (const [event, handler] of Object.entries(value || {})) {
          if (typeof handler === 'function') node.addEventListener(event, handler);
        }
      } else if (PROPERTY_KEYS.has(key)) {
        if (value !== undefined && value !== null) node[key] = value;
      } else if (value === undefined || value === null || value === false) {
        continue;
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (Array.isArray(child)) {
      append(node, child);
    } else if (typeof child === 'object' && typeof child.nodeType === 'number') {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
}

/** Remove all children of a node. Returns the node. */
export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

// Settings screen: API Base URL, Cognito region, Client ID, Client Secret (optional).
// The view never touches storage. It validates input and reports results through callbacks;
// the router (app.js) decides what to store and which screen to show next.
// Never log field values (the Client Secret in particular).

import { el, clear } from '../dom.js';
import { validateSettings, regionFromUrl } from '../settings.js';

const FIELDS = [
  {
    key: 'apiBaseUrl',
    label: 'API Base URL',
    type: 'url',
    hint: 'For example https://abc123.execute-api.us-west-2.amazonaws.com/prod/',
    autocomplete: 'url',
  },
  {
    key: 'region',
    label: 'Cognito region',
    type: 'text',
    hint: 'Filled in from the API Base URL when it contains a region, for example us-west-2.',
    autocomplete: 'off',
  },
  { key: 'clientId', label: 'Client ID', type: 'text', autocomplete: 'off' },
  {
    key: 'clientSecret',
    label: 'Client Secret (optional)',
    type: 'password',
    autocomplete: 'off',
    secret: true,
    optional: true,
  },
];

const SECURITY_NOTICE =
  'Security notice: the Client Secret and your sign-in tokens are stored in this browser ' +
  'and are readable by anyone with access to it. Use this app only on a device you trust.';

const CLEAR_CONFIRM =
  'Clear the saved settings? This also signs you out and removes cached data from this browser.';

/**
 * Render the Settings screen into `container` (its previous content is removed).
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {Settings|null} [options.settings]  stored settings; pre-fills the form. When present the
 *   screen is in "edit" mode and shows Cancel and Clear settings; when absent it is the first-run screen.
 * @param {boolean} [options.hasSession]  true when a signed-in Session exists (enables Test connection).
 * @param {(settings: Settings) => void} options.onSave  called with the validated, normalized value
 *   (Base URL ends with exactly one '/'). Not called when any field is invalid.
 * @param {() => void} [options.onCancel]  called when the user clicks Cancel (shown only in edit mode).
 * @param {() => void} [options.onClear]  called after the user confirms "Clear settings" (edit mode only).
 * @param {() => Promise<string | {ok: boolean, message: string}>} [options.testConnection]
 *   placeholder for task 6.3. When provided and `hasSession` is true, a "Test connection" button is shown.
 *   It is called on click; the resolved message (or a thrown error's message) is shown next to the button.
 *   It runs against the stored settings, not unsaved form values.
 * @returns {HTMLElement} the rendered section element
 */
export function renderSettingsView(container, options = {}) {
  const { settings = null, hasSession = false, onSave, onCancel, onClear, testConnection } = options;
  const editing = Boolean(settings);
  const inputs = {};
  const errors = {};

  // Region auto-fill: overwrite only when the region is empty or was itself auto-filled.
  let regionAutoFilled = false;

  const fieldNodes = FIELDS.map((field) => {
    const inputId = `settings-${field.key}`;
    const errorId = `${inputId}-error`;
    const hintId = field.hint ? `${inputId}-hint` : null;

    const input = el('input', {
      id: inputId,
      name: field.key,
      type: field.type,
      autocomplete: field.autocomplete,
      autocapitalize: 'off',
      spellcheck: 'false',
      required: !field.optional,
      'aria-describedby': hintId,
      value: settings && settings[field.key] ? settings[field.key] : '',
    });
    inputs[field.key] = input;

    const error = el('div', { id: errorId, class: 'field-error', hidden: true });
    errors[field.key] = { node: error, id: errorId, hintId };

    let control = input;
    if (field.secret) {
      const toggle = el(
        'button',
        {
          type: 'button',
          'aria-pressed': 'false',
          'aria-controls': inputId,
          on: {
            click: () => {
              const show = input.type === 'password';
              input.type = show ? 'text' : 'password';
              // Toggle-button pattern: the name stays fixed, aria-pressed carries the state.
              toggle.setAttribute('aria-pressed', String(show));
            },
          },
        },
        'Show secret',
      );
      control = el('div', { class: 'input-row' }, input, toggle);
    }

    return el(
      'div',
      { class: 'field' },
      el('label', { for: inputId }, field.label),
      field.hint ? el('div', { id: hintId, class: 'muted field-hint' }, field.hint) : null,
      control,
      error,
    );
  });

  inputs.apiBaseUrl.addEventListener('input', () => {
    const detected = regionFromUrl(inputs.apiBaseUrl.value);
    if (!detected) return;
    if (inputs.region.value.trim() === '' || regionAutoFilled) {
      inputs.region.value = detected;
      regionAutoFilled = true;
      setFieldError('region', null);
    }
  });
  inputs.region.addEventListener('input', () => {
    regionAutoFilled = false;
  });

  function setFieldError(key, message) {
    const { node, id, hintId } = errors[key];
    const input = inputs[key];
    if (message) {
      node.textContent = message;
      node.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', hintId ? `${hintId} ${id}` : id);
    } else {
      node.textContent = '';
      node.hidden = true;
      input.removeAttribute('aria-invalid');
      if (hintId) input.setAttribute('aria-describedby', hintId);
      else input.removeAttribute('aria-describedby');
    }
  }

  function readForm() {
    const out = {};
    for (const field of FIELDS) out[field.key] = inputs[field.key].value;
    return out;
  }

  function handleSubmit(event) {
    event.preventDefault();
    const { valid, errors: fieldErrors, value } = validateSettings(readForm());
    let firstInvalid = null;
    for (const field of FIELDS) {
      const message = fieldErrors[field.key] || null;
      setFieldError(field.key, message);
      if (message && !firstInvalid) firstInvalid = inputs[field.key];
    }
    if (!valid) {
      firstInvalid.focus();
      return;
    }
    if (typeof onSave === 'function') onSave(value);
  }

  const actions = el(
    'div',
    { class: 'form-actions' },
    el('button', { type: 'submit', class: 'btn-primary' }, 'Save'),
    editing && typeof onCancel === 'function'
      ? el('button', { type: 'button', on: { click: () => onCancel() } }, 'Cancel')
      : null,
    editing
      ? el(
          'button',
          {
            type: 'button',
            on: {
              click: () => {
                if (globalThis.confirm(CLEAR_CONFIRM) && typeof onClear === 'function') onClear();
              },
            },
          },
          'Clear settings',
        )
      : null,
  );

  const form = el(
    'form',
    { class: 'settings-form', novalidate: true, 'aria-labelledby': 'settings-title', on: { submit: handleSubmit } },
    fieldNodes,
    actions,
  );

  const section = el(
    'section',
    { class: 'panel settings-view', 'aria-labelledby': 'settings-title' },
    el('h1', { id: 'settings-title' }, editing ? 'Settings' : 'Connect to the HR API'),
    editing
      ? null
      : el('p', { class: 'muted' }, 'Enter the connection details once. They are saved in this browser.'),
    form,
    el('p', { class: 'notice', role: 'note' }, SECURITY_NOTICE),
    renderTestConnection(hasSession, testConnection),
  );

  clear(container);
  container.appendChild(section);
  return section;
}

/** Test connection area (task 6.3 supplies `testConnection`). Returns null when not applicable. */
function renderTestConnection(hasSession, testConnection) {
  if (!hasSession || typeof testConnection !== 'function') return null;

  const result = el('div', { class: 'test-result', role: 'status', 'aria-live': 'polite' });
  const spinner = el('span', { class: 'spinner', hidden: true, 'aria-hidden': 'true' });
  const button = el(
    'button',
    {
      type: 'button',
      on: {
        click: async () => {
          button.disabled = true;
          spinner.hidden = false;
          result.className = 'test-result';
          result.textContent = 'Testing connection…';
          try {
            const outcome = await testConnection();
            const ok = typeof outcome === 'object' && outcome !== null ? outcome.ok !== false : true;
            const message = typeof outcome === 'object' && outcome !== null ? outcome.message : outcome;
            result.className = ok ? 'test-result test-ok' : 'test-result error-text';
            result.textContent = String(message ?? (ok ? 'Connection works.' : 'Connection failed.'));
          } catch (err) {
            result.className = 'test-result error-text';
            result.textContent = (err && (err.userMessage || err.message)) || 'Connection failed.';
          } finally {
            button.disabled = false;
            spinner.hidden = true;
          }
        },
      },
    },
    'Test connection',
  );

  return el(
    'div',
    { class: 'test-connection' },
    el('h2', null, 'Test connection'),
    el('p', { class: 'muted' }, 'Calls GET /employees?limit=1 with your current sign-in and saved settings.'),
    el('div', { class: 'form-actions' }, button, spinner),
    result,
  );
}

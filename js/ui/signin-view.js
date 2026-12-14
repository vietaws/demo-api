// Sign-in screen: username and password.
// The view never touches storage and never keeps the password: the field is cleared after every
// attempt and the value is only passed to onSubmit. The router (app.js) calls Cognito and decides
// what to store and which screen to show next. Never log field values.

import { el, clear } from '../dom.js';

const GENERIC_ERROR = 'Sign-in failed. Try again.';

/**
 * Render the Sign-in screen into `container` (its previous content is removed).
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {string} [options.message]  optional notice shown at the top (for example
 *   "Your session has expired. Sign in again.").
 * @param {(username: string, password: string) => Promise<void>} options.onSubmit
 *   performs the sign-in. Resolve on success (the router switches screens). Reject with an AuthError
 *   (or any error) on failure; its `userMessage` is shown inline.
 * @returns {HTMLElement} the rendered section element
 */
export function renderSignInView(container, options = {}) {
  const { message, onSubmit } = options;

  const username = el('input', {
    id: 'signin-username',
    name: 'username',
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'off',
    spellcheck: 'false',
    required: true,
  });
  const password = el('input', {
    id: 'signin-password',
    name: 'password',
    type: 'password',
    autocomplete: 'current-password',
    required: true,
  });

  const errorArea = el('div', { id: 'signin-error', class: 'error-text signin-error', role: 'alert' });
  const spinner = el('span', { class: 'spinner', hidden: true, 'aria-hidden': 'true' });
  const status = el('span', { class: 'muted', role: 'status', 'aria-live': 'polite' });
  const submit = el('button', { type: 'submit', class: 'btn-primary' }, 'Sign in');

  let busy = false;

  function setError(text) {
    errorArea.textContent = text || '';
    if (text) {
      username.setAttribute('aria-describedby', 'signin-error');
      password.setAttribute('aria-describedby', 'signin-error');
    } else {
      username.removeAttribute('aria-describedby');
      password.removeAttribute('aria-describedby');
    }
  }

  function setBusy(on) {
    busy = on;
    submit.disabled = on;
    spinner.hidden = !on;
    status.textContent = on ? 'Signing in…' : '';
    if (on) form.setAttribute('aria-busy', 'true');
    else form.removeAttribute('aria-busy');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;

    const user = username.value.trim();
    const pass = password.value;
    if (!user || !pass) {
      setError(!user ? 'Enter your username.' : 'Enter your password.');
      (!user ? username : password).focus();
      return;
    }

    setError('');
    setBusy(true);
    // Requirement 4.9: the password is not kept in the DOM after the attempt starts.
    password.value = '';
    try {
      if (typeof onSubmit === 'function') await onSubmit(user, pass);
    } catch (err) {
      setError((err && err.userMessage) || GENERIC_ERROR);
      password.focus();
    } finally {
      setBusy(false);
    }
  }

  const form = el(
    'form',
    { class: 'signin-form', novalidate: true, 'aria-labelledby': 'signin-title', on: { submit: handleSubmit } },
    el('div', { class: 'field' }, el('label', { for: 'signin-username' }, 'Username'), username),
    el('div', { class: 'field' }, el('label', { for: 'signin-password' }, 'Password'), password),
    errorArea,
    el('div', { class: 'form-actions' }, submit, spinner, status),
  );

  const section = el(
    'section',
    { class: 'panel signin-view', 'aria-labelledby': 'signin-title' },
    el('h1', { id: 'signin-title' }, 'Sign in'),
    message ? el('p', { class: 'notice signin-message', role: 'status' }, message) : null,
    form,
  );

  clear(container);
  container.appendChild(section);
  username.focus();
  return section;
}

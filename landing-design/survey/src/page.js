const start = performance.now();
const $ = (selector) => document.querySelector(selector);
const text = (id) => form.copy[id].text;
const page = $('form');
const button = $('button[type=submit]');
const resend = $('#resend');
const retry = $('#retry');
const feedback = $('[role=status]');
const alertBox = $('[role=alert]');
function add(parent, tag, content = '') {
  const el = document.createElement(tag);
  el.textContent = content;
  parent.append(el);
  return el;
}
function option(parent, name, value, title, type) {
  const label = add(parent, 'label');
  const input = add(label, 'input');
  Object.assign(input, { type, name, value, checked: value === '0' });
  label.append(title);
  return input;
}
function counts(group, q) {
  for (const [id, title] of Object.entries(q.options)) {
    const row = add(group, 'div');
    row.className = 'row';
    add(row, 'span', title);
    for (const n of form.counts) option(row, id, n, n, 'radio').setAttribute('aria-label', title + ' ' + n);
  }
  const hint = add(group, 'p', text('warning'));
  hint.id = 'warning';
  hint.hidden = true;
  group.onchange = () => {
    hint.hidden = page.elements.mac.value !== '0';
  };
}
function choices(group, id, q) {
  const grid = add(group, 'div');
  grid.className = 'grid';
  const multi = q.type === 'multi';
  for (const [value, label] of Object.entries(q.options)) option(grid, id, value, label, multi ? 'checkbox' : 'radio');
  if (!multi) return;
  const extra = add(group, 'input');
  Object.assign(extra, {
    type: 'text',
    name: id + '_other',
    hidden: true,
    placeholder: text('other'),
    maxLength: form.otherMax,
  });
  extra.setAttribute('aria-label', q.title + text('other'));
  grid.onchange = ({ target }) => {
    if (target.checked)
      for (const input of grid.querySelectorAll('input')) {
        if ((target.value === 'none') !== (input.value === 'none')) input.checked = false;
      }
    extra.hidden = !grid.querySelector('[value=other]').checked;
  };
}
function question(id, title, info, description) {
  const group = add($('#questions'), 'fieldset');
  group.id = id;
  const legend = add(group, 'legend', title);
  if (info) add(legend, 'small', info);
  if (description) {
    const detail = add(group, 'p', description);
    detail.id = id + '-description';
    detail.className = 'description';
    group.setAttribute('aria-describedby', detail.id);
  }
  add(group, 'p').className = 'error';
  return group;
}
function contact(selector, id) {
  const line = $(selector);
  line.textContent = text(id) + ' ';
  add(line, 'a', text('contact')).href = 'mailto:' + text('contact');
}
function heading(title, intro) {
  document.title = text(title) + ' · Vibench';
  $('h1').textContent = text(title);
  $('#intro').textContent = intro;
}
function statement() {
  const dialog = $('#statement');
  $('#open-privacy').onclick = () => dialog.showModal();
  $('#close-privacy').onclick = () => dialog.close();
  dialog.onclick = ({ clientX, clientY }) => {
    const box = dialog.getBoundingClientRect();
    const inside = clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
    if (!inside) dialog.close();
  };
}
function render() {
  heading('title', text('intro'));
  for (const [id, q] of Object.entries(form.questions)) {
    const group = question(id, q.title, q.hint ?? (q.type === 'counts' ? text('counts') : null), q.description);
    if (q.type === 'counts') counts(group, q);
    else choices(group, id, q);
  }
  const note = add(question('message', text('message'), text('optional')), 'textarea');
  Object.assign(note, { name: 'message', maxLength: form.messageMax, rows: 3 });
  note.setAttribute('aria-label', text('message'));
  const email = add(question('email', text('email')), 'input');
  Object.assign(email, { name: 'email', type: 'email', required: true, autocomplete: 'email', maxLength: 254 });
  email.placeholder = text('emailPlaceholder');
  email.setAttribute('aria-label', text('email'));
  $('#summary').textContent = text('privacySummary');
  $('#open-privacy').textContent = text('privacyOpen');
  $('#statement-title').textContent = text('privacyOpen');
  $('#close-privacy').textContent = text('privacyClose');
  statement();
  $('#storage').textContent = text('privacy');
  $('#delivery').textContent = text('delivery');
  contact('#deletion', 'deletion');
  $('#consent span').textContent = text('consent');
  for (const group of page.querySelectorAll('fieldset')) {
    const hint = group.querySelector('.error');
    hint.id = group.id + '-error';
    for (const field of group.querySelectorAll('input,textarea')) field.setAttribute('aria-describedby', hint.id);
    group.oninput = () => fieldError(group, '');
  }
  button.textContent = text('submit');
  $('#wait').textContent = text('wait');
  resend.textContent = text('resend');
  retry.textContent = text('retry');
  contact('#support', 'support');
  $('#back').textContent = text('back');
  page.hidden = false;
}
function read() {
  const data = new FormData(page);
  const answers = { message: data.get('message') };
  const missing = [];
  for (const [id, q] of Object.entries(form.questions)) {
    if (q.type === 'counts') {
      const rows = Object.keys(q.options).map((k) => [k, data.get(k)]);
      answers[id] = Object.fromEntries(rows);
      if (!rows.some(([, n]) => n !== '0')) missing.push(id);
    } else {
      const values = data.getAll(id);
      if (!values.length && q.required) missing.push(id);
      answers[id] = q.type === 'multi' ? values : values[0];
      if (q.type === 'multi' && values.includes('other')) answers[id + '_other'] = data.get(id + '_other');
    }
  }
  const email = data.get('email').trim();
  if (!$('input[type=email]').validity.valid || !/@[^@]+\./.test(email)) missing.push('email');
  const consent = data.has('consent');
  if (!consent) missing.push('consent');
  return {
    missing,
    body: {
      version: form.version,
      consent,
      email,
      answers,
      website: data.get('website'),
      elapsed_ms: Math.floor(performance.now() - start),
    },
  };
}
function fieldError(group, message) {
  group.querySelector('.error').textContent = message;
  for (const field of group.querySelectorAll('input,textarea')) {
    if (message) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }
}
function errors(fields) {
  if (fields.includes('form')) {
    alertBox.textContent = text('refresh');
    return;
  }
  const messages = { email: 'badEmail', machines: 'counts', consent: 'confirm', message: 'optional' };
  let first;
  for (const group of page.querySelectorAll('fieldset')) {
    const invalid = fields.includes(group.id);
    fieldError(group, invalid ? text(messages[group.id] ?? 'missing') : '');
    if (invalid) first ??= group;
  }
  if (!first) {
    alertBox.textContent = text('failed');
    return;
  }
  first.querySelector('input,textarea').focus({ preventScroll: true });
  first.scrollIntoView({ block: 'start' });
}
function post(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
}
const copy = form.recovery;
const recovery = $('#recovery');
const recover = $('#recover');
const recipient = $('#recipient');
let capacity = 'checking';
let late = false;
let received;
let requested = false;
const gettingCode = () => ['#code', '#status'].includes(location.hash);

function show() {
  const code = gettingCode();
  const receipt = !code && received;
  const full = capacity === 'full';
  $('#get-code').hidden = code || !!receipt;
  $('#support').hidden = !code && !receipt;
  recovery.hidden = !code;
  $('section').hidden = !receipt;
  page.hidden = code || !!receipt || (full && !late);
  button.disabled = full || submitting;
  $('#intro').hidden = full && !code && !receipt;
  $('#capacity').hidden = !!receipt || capacity === 'open';
  $('#capacity p').textContent = full ? (code ? copy.fullCode : copy.full + (late ? copy.late : '')) : copy.checking;
  $('#recheck').hidden = !full || code;
  if (code) headingForCode();
  else if (receipt) {
    heading(
      receipt.paused ? 'recorded' : 'success',
      receipt.paused ? text('paused') : text('sent').replace('{email}', () => receipt.email),
    );
    $('#again').hidden = receipt.paused;
  } else heading('title', text('intro'));
}

function headingForCode() {
  const title = requested ? copy.received : copy.title;
  document.title = title + ' · Vibench';
  $('h1').textContent = title;
  $('#intro').textContent = requested ? copy.result : copy.intro;
}

async function checkCapacity() {
  $('#recheck').disabled = true;
  try {
    const response = await post('/survey/capacity', {});
    capacity = response.ok ? (await response.json()).state : 'checking';
  } catch {
    capacity = 'checking';
  }
  $('#recheck').disabled = false;
  if (capacity !== 'full') late = false;
  show();
}

async function requestResend(email, submit, output) {
  if (submit.disabled) return;
  submit.disabled = true;
  if (submit === resend) retry.disabled = true;
  else recipient.readOnly = true;
  submit.textContent = text('pending');
  output.textContent = '';
  try {
    const response = await post('/survey/resend', { email });
    if (response.status === 204 && submit !== resend) {
      requested = true;
      show();
      if (gettingCode()) $('h1').focus();
    } else if (response.status === 400 && submit !== resend) {
      invalidRecipient();
    } else {
      const messages = { 204: 'requested', 429: 'limited', 503: 'resendPaused' };
      output.textContent = text(messages[response.status] ?? 'resendFailed');
    }
  } catch {
    output.textContent = text('resendFailed');
  } finally {
    submit.disabled = false;
    if (submit === resend) retry.disabled = false;
    else recipient.readOnly = false;
    submit.textContent = submit === resend ? text('resend') : copy.submit;
  }
}

function invalidRecipient() {
  $('#issue').textContent = text('badEmail');
  recipient.setAttribute('aria-invalid', 'true');
  recipient.focus();
}

function navigate() {
  requested = false;
  show();
  $('h1').focus();
  window.scrollTo(0, 0);
}

function setupRecovery() {
  $('#get-code').textContent = copy.entry;
  $('#recheck').textContent = copy.check;
  $('#recheck').onclick = checkCapacity;
  $('#recover label').textContent = copy.label;
  $('#recover button').textContent = copy.submit;
  $('#apply').textContent = copy.back;
  $('#apply').onclick = () => {
    if (received) {
      received = undefined;
      $('[name=consent]').checked = false;
    }
  };
  $('#limit').textContent = copy.limit;
  $('#legacy').textContent = copy.legacy;
  recipient.oninput = () => {
    requested = false;
    recipient.removeAttribute('aria-invalid');
    $('#issue').textContent = '';
    headingForCode();
  };
  recover.onsubmit = (event) => {
    event.preventDefault();
    const email = recipient.value.trim();
    if (!recipient.validity.valid || !/@[^@]+\./.test(email)) return invalidRecipient();
    requested = false;
    headingForCode();
    requestResend(email, $('#recover button'), $('#issue'));
  };
  resend.onclick = () => requestResend(received.email, resend, feedback);
  retry.onclick = () => {
    received = undefined;
    show();
    $('[name=consent]').checked = false;
    const email = page.querySelector('input[type=email]');
    email.focus();
    email.select();
  };
  window.addEventListener('hashchange', navigate);
  show();
  checkCapacity();
}

let submitting = false;
page.onsubmit = async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  alertBox.textContent = '';
  const { missing, body } = read();
  if (missing.length) return errors(missing);
  submitting = button.disabled = true;
  button.textContent = text('pending');
  try {
    const response = await post('/survey/submit', body);
    if (response.status === 204 || response.status === 503) {
      received = { email: body.email, paused: response.status === 503 };
      feedback.textContent = '';
      if (!gettingCode()) navigate();
    } else if (response.status === 409) {
      late = true;
      capacity = 'full';
      show();
      if (!gettingCode()) window.scrollTo(0, 0);
    } else if (response.status === 400) errors((await response.json()).fields);
    else alertBox.textContent = text(response.status === 429 ? 'limited' : 'failed');
  } catch {
    alertBox.textContent = text('failed');
  } finally {
    submitting = false;
    button.disabled = capacity === 'full';
    button.textContent = text('submit');
  }
};
if ($('#consent input') && recover) {
  render();
  setupRecovery();
} else heading('title', text('refresh'));

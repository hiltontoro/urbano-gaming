/* Account-owned requests; only the server may approve an organizer. No email, grant or role is accepted from the browser. */
(() => {
  const content = document.getElementById('content'), list = document.getElementById('requests'), review = document.getElementById('review'), enter = document.getElementById('signin');
  const el = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
  // Each string of the page carries both languages with it, so a change of language rewrites it where it is and keeps what was typed.
  // What people typed (venue, name, address) never goes through here.
  const english = () => !!(window.UrbanoI18n && window.UrbanoI18n.getLang && window.UrbanoI18n.getLang() === 'en');
  const paint = (node) => { node.textContent = english() ? node.dataset.en : node.dataset.es; };
  const write = (node, es, en) => { node.dataset.es = es; node.dataset.en = en; paint(node); return node; };
  const say = (tag, es, en) => write(el(tag), es, en);
  const repaint = () => { document.querySelectorAll('[data-en]').forEach(paint); document.title = english() ? 'Host a Trivia Night — URBANO Gaming' : 'Organizar una Trivia Night — URBANO Gaming'; };
  document.querySelectorAll('[data-en]').forEach((node) => { node.dataset.es = node.textContent; });
  repaint();
  if (window.UrbanoI18n && window.UrbanoI18n.onChange) window.UrbanoI18n.onChange(repaint);

  const REQUEST_STATE = {
    PENDING: ['Tu solicitud está pendiente de revisión.', 'Your request is waiting for review.'],
    REJECTED: ['Tu solicitud no fue aprobada. Contactá a URBANO para consultar.', 'Your request was not approved. Contact URBANO to ask about it.'],
    REVOKED: ['Tu autorización fue revocada.', 'Your authorization was revoked.'],
  };
  const REVIEW_STATE = { PENDING: ['Pendiente', 'Pending'], APPROVED: ['Aprobada', 'Approved'], REJECTED: ['Rechazada', 'Rejected'], REVOKED: ['Revocada', 'Revoked'] };
  const UNCONFIRMED_SEND = ['No se pudo confirmar el envío. Consultá el estado antes de repetir.', 'We could not confirm the request was sent. Check its status before sending it again.'];
  const UNCONFIRMED_DECISION = ['No se pudo confirmar la decisión. Consultá el estado.', 'We could not confirm the decision. Check the status.'];
  let generation = 0;
  async function call(path, body) {
    const token = await UrbanoAuth.getAccessToken();
    return fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token || ''}` }, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
  }
  async function refresh() {
    const turn = ++generation;
    content.replaceChildren(say('p', 'Consultando tu cuenta…', 'Checking your account…')); list.replaceChildren(); review.hidden = true; enter.hidden = true;
    const state = await UrbanoAuth.getState();
    if (turn !== generation) return;
    if (state.status !== 'authenticated') { enter.hidden = false; content.replaceChildren(say('p', 'Iniciá sesión o creá tu cuenta para solicitar acceso.', 'Log in or create your account to request access.')); return; }
    const response = await call('/api/gaming/trivia/organizer');
    if (turn !== generation) return;
    if (!response.ok) { content.replaceChildren(say('p', 'No pudimos consultar el acceso. Intentá nuevamente.', 'We could not check your access. Please try again.')); return; }
    const status = await response.json();
    if (turn !== generation) return;
    content.replaceChildren();
    if (status.authorized) { const link = say('a', 'Abrir una sala de Trivia', 'Open a Trivia room'); link.href = '/host.html?experience=trivia'; link.className = 'btn-primary'; content.append(link); }
    else if (status.requestState) content.append(say('p', ...(REQUEST_STATE[status.requestState] || ['Tu solicitud fue revisada.', 'Your request was reviewed.'])));
    else {
      const form = el('form'), label = el('label'), input = el('input'); input.required = true; input.maxLength = 160; input.name = 'venueName';
      label.append(say('span', 'Nombre del local o evento', 'Name of the venue or event'), input);
      const button = say('button', 'Enviar solicitud', 'Send request'), result = el('p'); button.className = 'btn-primary'; form.append(label, button, result); content.append(form);
      form.addEventListener('submit', async (e) => { e.preventDefault(); button.disabled = true; try { const r = await call('/api/gaming/trivia/organizer', { venueName: input.value }); if (turn !== generation) return; if (r.ok) await refresh(); else write(result, ...UNCONFIRMED_SEND); } catch (_) { if (turn === generation) write(result, ...UNCONFIRMED_SEND); } finally { button.disabled = false; } });
    }
    const verification = say('a', 'Verificar mi correo', 'Verify my email'); verification.href = '/verificar-correo.html'; verification.className = 'btn-secondary';
    content.append(say('p', 'Organizar requiere autorización y correo verificado. Participar no exige verificar el correo.', 'Hosting needs authorization and a verified email. Playing does not require verifying your email.'), verification);
    // The review route itself decides whether the current account has governance authority.
    const access = await call('/api/gaming/trivia/organizer/review');
    if (turn !== generation) return;
    if (access.ok) review.hidden = false;
  }
  document.getElementById('load-review').onclick = async () => {
    const turn = generation; list.replaceChildren();
    const response = await call('/api/gaming/trivia/organizer/review'); if (turn !== generation) return;
    if (!response.ok) { list.replaceChildren(say('p', 'No tenés acceso a estas solicitudes.', 'You do not have access to these requests.')); return; }
    for (const r of (await response.json()).requests) {
      const section = el('section'); section.className = 'request';
      section.append(
        el('h3', r.venue_name),
        REVIEW_STATE[r.state] ? say('p', ...REVIEW_STATE[r.state]) : el('p', r.state),
        r.applicant_name ? el('p', r.applicant_name) : say('p', 'Cuenta sin perfil', 'Account without a profile'),
        r.applicant_email ? el('p', r.applicant_email) : say('p', 'Correo no disponible', 'Email not available'),
        r.applicant_email_verified ? say('p', 'Correo verificado', 'Email verified') : say('p', 'Correo pendiente de verificación', 'Email not verified yet'),
      );
      for (const [decision, es, en] of (r.state === 'PENDING' ? [['APPROVE', 'Autorizar organizador', 'Authorize host'], ['REJECT', 'Rechazar', 'Reject']] : r.state === 'APPROVED' ? [['REVOKE', 'Revocar autorización', 'Revoke authorization']] : [])) {
        const button = say('button', es, en); button.type = 'button'; button.className = decision === 'APPROVE' ? 'btn-primary' : 'btn-secondary'; section.append(button);
        button.onclick = async () => {
          if (!confirm(`${button.textContent}: ${r.venue_name} — ${r.applicant_email || (english() ? 'email not available' : 'correo no disponible')}?`)) return;
          button.disabled = true;
          try { const result = await call('/api/gaming/trivia/organizer/review', { requestId: r.request_id, decision }); if (turn !== generation) return; section.append(say('p', ...(result.ok ? ['Decisión registrada.', 'Decision recorded.'] : UNCONFIRMED_DECISION))); }
          catch (_) { if (turn === generation) section.append(say('p', ...UNCONFIRMED_DECISION)); }
        };
      }
      list.append(section);
    }
  };
  const failed = () => { content.replaceChildren(say('p', 'No pudimos consultar tu cuenta.', 'We could not check your account.')); };
  // The header holds the account (a link to the profile once someone is signed in); the button of the page only opens the same window,
  // and is shown only while nobody is signed in.
  const headerButton = document.getElementById('btn-signin');
  if (headerButton) UrbanoAuth.attachSignInButton(headerButton, document.getElementById('signin-status'), { accountLink: document.getElementById('account-link') });
  enter.addEventListener('click', () => { UrbanoAuth.openSignIn(); });
  UrbanoAuth.onIdentityReset(() => { generation++; content.replaceChildren(); review.hidden = true; list.replaceChildren(); });
  UrbanoAuth.onIdentityChange(() => refresh().catch(failed)); refresh().catch(failed);
})();

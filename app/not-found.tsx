/**
 * The page at any address that does not exist (the status stays 404, so search engines and link checkers still see an error).
 *
 * It uses the colours of the rest of the site (ink background, ivory words, purple action) and nothing else from it: no site script, no
 * stylesheet, no request to the API. The style is a constant string written here, never built from the address that was asked for, so
 * nothing the visitor typed reaches the page.
 */
const STYLE = `
html,body{margin:0;background:#0a0a0a;color:#f5f1e8}
.nf{box-sizing:border-box;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:32px 24px;text-align:center;font-family:Montserrat,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.nf-mark{display:block;width:72px;height:auto;border-radius:18px;margin:0 0 28px}
.nf-code{margin:0 0 10px;font-size:13px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#b57cff}
.nf-title{margin:0 0 12px;font-size:clamp(26px,6vw,36px);font-weight:800;line-height:1.15}
.nf-text{margin:0 0 28px;max-width:34ch;font-size:16px;line-height:1.5;color:rgba(245,241,232,.86)}
.nf-btn{display:inline-block;padding:14px 26px;border-radius:14px;background:#7c3aed;color:#fff;font-size:16px;font-weight:700;text-decoration:none;box-shadow:0 0 0 1px rgba(181,124,255,.45),0 10px 30px rgba(124,58,237,.4)}
.nf-btn:hover{background:#8b5cf6}
.nf-btn:focus-visible{outline:3px solid #b57cff;outline-offset:3px}
`;

export default function NotFound() {
  return (
    <main className="nf">
      <style dangerouslySetInnerHTML={{ __html: STYLE }} />
      <img className="nf-mark" src="/urbano-mark.svg" width={72} height={78} alt="URBANO" />
      <p className="nf-code">Error 404</p>
      <h1 className="nf-title">Esta página no existe</h1>
      <p className="nf-text">El enlace puede estar mal escrito o la página ya no está disponible.</p>
      <a className="nf-btn" href="/">
        Volver al inicio
      </a>
    </main>
  );
}

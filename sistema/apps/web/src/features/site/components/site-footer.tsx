import { Link } from 'react-router';
import { ArrowUp } from 'lucide-react';
import { OFFICE } from '../site-content';
import { prefersReducedMotion, TEAM_LOGIN_PATH } from './site-ui';

/** The wordmark row under the panel: "efficio" repeated, drifting sideways (still with reduced motion). */
function Wordmark() {
  const group = (
    <span className="site-mark__group">
      <span>efficio<sup className="site-reg">®</sup></span>
      <span>efficio<sup className="site-reg">®</sup></span>
      <span>efficio<sup className="site-reg">®</sup></span>
    </span>
  );
  return (
    <div className="site-mark" aria-hidden>
      <div className="site-mark__track">
        {group}
        {group}
      </div>
    </div>
  );
}

export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      {/* The big navy panel and the two buttons went (owner, 02/12/2026): one line with the legal data. */}
      <div className="site-footer__line">
        <p>
          © {year} {OFFICE.name} · CNPJ {OFFICE.cnpj} · Contador responsável {OFFICE.crc} · Efficio® é marca registrada no INPI
        </p>
        <nav aria-label="Rodapé" className="site-footer__line-links">
          <Link to={TEAM_LOGIN_PATH}>Acesso da equipe</Link>
          <Link to="/termos">Termos de uso</Link>
          <Link to="/privacidade">Privacidade</Link>
        </nav>
      </div>

      <div className="site-footer__end">
        <Wordmark />
        <button
          type="button"
          className="site-top"
          aria-label="Voltar ao topo"
          onClick={() => {
            window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
            document.querySelector<HTMLElement>('.site-logo')?.focus({ preventScroll: true });
          }}
        >
          <ArrowUp aria-hidden strokeWidth={1.6} />
        </button>
      </div>
    </footer>
  );
}

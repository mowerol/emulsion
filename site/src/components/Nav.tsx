import { asset, site } from '../site.ts';
export default function Nav() {
  return (
    <nav className="nav">
      <div className="wrap nav-inner">
        <a href="#top" className="brand">
          <img src={asset('assets/emulsion-logo.png')} alt="" width={26} height={26} />
          Emulsion
        </a>
        <div className="nav-links">
          <a href="#looks">Looks</a>
          <a href="#film">Film</a>
          <a href="#denoise">Denoise</a>
          <a href="#library">Library</a>
          <a href="#foundations">Foundations</a>
          <a href="#faq">FAQ</a>
        </div>
        <a href={site.downloadUrl} className="btn btn-light btn-sm">Download</a>
      </div>
    </nav>
  );
}

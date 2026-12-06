import { Component, type ReactNode } from "react";
import { isChunkError, reloadOnceForChunk } from "../lib/lazyPage";
// Bir sayfada beklenmedik hata olursa bütün site beyaz kalmasın: hata yakalanır,
// ziyaretçiye yenileme ve ana sayfa seçeneği gösterilir. resetKey (adres) değişince
// sınır kendini sıfırlar; başka sayfaya geçen ziyaretçi hata ekranında takılmaz.
type Props = { children: ReactNode; resetKey?: string; lang?: "tr" | "en" };
type State = { error: Error | null };
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error(error);
    if (isChunkError(error)) reloadOnceForChunk();
  }
  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    const en = this.props.lang === "en";
    return (
      <div className="app-loading" role="alert">
        <h1>{en ? "Something went wrong." : "Bir aksilik oldu."}</h1>
        <p>
          {en
            ? "This page could not be shown. Refreshing usually fixes it; your reservation and coupons are safe."
            : "Bu sayfa gösterilemedi. Sayfayı yenilemek genellikle sorunu çözer; rezervasyonunuz ve kuponlarınız güvende."}
        </p>
        <button className="btn" onClick={() => window.location.reload()}>
          {en ? "Refresh page" : "Sayfayı yenile"}
        </button>
        <a className="text-link" href={en ? "/en" : "/"}>
          {en ? "Back to home" : "Ana sayfaya dön"}
        </a>
      </div>
    );
  }
}

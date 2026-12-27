import {
  DepartureManager,
  ReservationManager,
  CampaignManager,
  DailyReport,
  NotificationManager,
} from "../components/OperationsDesk";
import { PassengerLists } from "../components/admin/PassengerLists";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  LogOut,
  RefreshCw,
  ExternalLink,
  Ticket,
  BedDouble,
  MessageSquareText,
  ClipboardCheck,
  FileSpreadsheet,
  Instagram,
  Bus,
  Users,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
  Menu,
  X,
  LayoutDashboard,
  FileText,
  BarChart3,
  CalendarDays,
  Inbox,
  Newspaper,
  BellRing,
  Gift,
  Mail,
  Star,
  Plug,
  Search,
  Wallet,
  ChevronDown,
  CarFront,
  CircleX,
  Receipt,
} from "lucide-react";
import { MonthReport } from "../components/admin/MonthReport";
import { CancellationReport } from "../components/admin/CancellationReport";
import { FinancePanel } from "../components/admin/FinancePanel";
import { InvoicingSettings } from "../components/admin/InvoicingSettings";
import { Invoices } from "../components/admin/InvoiceList";
import { ContentManager, ServiceVehiclesManager } from "../components/admin/ContentManager";
import { Overview } from "../components/admin/Overview";
import { RequestManager } from "../components/admin/RequestManager";
import { ArticleManager } from "../components/admin/ArticleManager";
import { InterestManager } from "../components/admin/InterestManager";
import { HotelManager } from "../components/admin/HotelManager";
import { GuestReviews } from "../components/admin/GuestReviews";
import { CommandPalette } from "../components/admin/CommandPalette";
import { FeedbackProvider, useFeedback } from "../components/admin/feedback";
import "../admin.css";
import {
  AppUpdateBanner,
  InstallBanner,
  PushSettings,
  SessionList,
} from "../components/admin/MobileApp";
import { disablePush, enablePush, onAppNotificationOpen, registerAppWorker } from "../lib/native";
import { TourOperations } from "../components/TourOperations";
import { InstagramManager } from "../components/InstagramManager";
import {
  AdminLogin,
  AdminAccount,
  FirstOwnerSetup,
  ForcedTwoFactor,
  isTwoFactorRequired,
  ROLE_LABELS,
  type AdminMe,
  type AdminRole,
} from "../components/admin/AdminAuth";
import { ServiceDesk } from "../components/admin/ServiceDesk";
import {
  UserManager,
  AuditLog,
  KvkkTools,
} from "../components/admin/AdminOwner";
import { api, post, ApiError } from "../lib/api";
import type { Catalog, ReviewsResponse } from "../lib/types";
// Menü işe göre gruplanır; her sekmenin kendi simgesi vardır.
const ALL_TABS = [
  ["overview", "Özet", LayoutDashboard, "Operasyon"],
  ["reservations", "Rezervasyonlar", Ticket, "Operasyon"],
  ["departures", "Sefer planı", CalendarDays, "Operasyon"],
  ["services", "Transfer ve özel işler", CarFront, "Operasyon"],
  ["daily", "Günlük operasyon", ClipboardCheck, "Operasyon"],
  ["passengers", "Yolcu listeleri", FileSpreadsheet, "Operasyon"],
  ["requests", "Gelen talepler", Inbox, "Operasyon"],
  ["interest", "Bekleme ve ön kayıt", BellRing, "Operasyon"],
  ["finance", "Finans", Wallet, "Satış"],
  ["invoices", "Faturalar", Receipt, "Satış"],
  ["reports", "Aylık rapor", BarChart3, "Satış"],
  ["cancellations", "İptal raporu", CircleX, "Satış"],
  ["campaigns", "Kampanyalar", Gift, "Satış"],
  ["content", "Tur ve site metinleri", FileText, "Turlar ve site"],
  ["vehicles", "Hizmet araçları", CarFront, "Turlar ve site"],
  ["operations", "Araç düzeni ve transfer", Bus, "Turlar ve site"],
  ["articles", "Rehber yazıları", Newspaper, "Turlar ve site"],
  ["hotels", "Anlaşmalı oteller", BedDouble, "Turlar ve site"],
  // Seyrek kullanılanlar: menüde kapalı gelir.
  ["notifications", "Bildirim kuyruğu", Mail, "Yönetim"],
  ["reviews", "Yorumlar", Star, "Yönetim"],
  ["instagram", "Instagram", Instagram, "Yönetim"],
  ["integrations", "Bağlantılar", Plug, "Yönetim"],
  ["users", "Kullanıcılar", Users, "Yönetim"],
  ["audit", "Denetim kaydı", ScrollText, "Yönetim"],
  ["kvkk", "KVKK", ShieldCheck, "Yönetim"],
] as const;
// Tura ait ayarların bulunduğu sayfalar arasında kısa yollar.
const RELATED: Record<string, [string, string][]> = {
  departures: [
    ["content", "Tur metni, fotoğrafı ve fiyatı → Tur ve site metinleri"],
    ["operations", "Araç düzeni, satış açık/kapalı ve transfer fiyatları → Araç düzeni ve transfer"],
  ],
  operations: [
    ["departures", "Tarih, saat, rehber ve plaka → Sefer planı"],
    ["content", "Tur metni, fotoğrafı ve fiyatı → Tur ve site metinleri"],
  ],
  content: [
    ["vehicles", "Hizmet sayfalarındaki araç fotoğrafları → Hizmet araçları"],
    ["departures", "Tarih, saat, rehber ve plaka → Sefer planı"],
    ["operations", "Araç düzeni ve transfer fiyatları → Araç düzeni ve transfer"],
  ],
};
// Menüde açılıp kapanan gruplar (seçim tarayıcıda hatırlanır; içindeki sekme açıksa grup açık görünür).
const COLLAPSIBLE_GROUPS = ["Yönetim"];
const NAV_OPEN_KEY = "rota-nav-open-groups";
type Tab = (typeof ALL_TABS)[number];
// Telefonda alt çubukta duran sekmeler; diğerleri "Diğer" menüsünde.
const MOBILE_PRIMARY = ["overview", "reservations", "departures", "daily"];
const SHORT_LABELS: Record<string, string> = {
  overview: "Özet",
  reservations: "Rezervasyon",
  departures: "Seferler",
  daily: "Günlük",
};
type Counts = { pending: number; cancellationRequests: number; newRequests: number };
// Telefonda tablo satırları kart olur: her hücreye sütun başlığı etiket olarak yazılır.
function useTableLabels(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const apply = () =>
      el.querySelectorAll("table").forEach((table) => {
        const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent?.trim() || "");
        table.querySelectorAll("tbody tr").forEach((tr) =>
          [...tr.children].forEach((td, i) => {
            if (heads[i] && td.getAttribute("data-label") !== heads[i]) td.setAttribute("data-label", heads[i]);
          }),
        );
      });
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  });
}
// Rehber yalnız günlük operasyonu görür (sefer düzenleme ve kampanya ayarları sunucuda kapalı).
const GUIDE_TABS = ["daily"];
const OWNER_TABS = ["users", "audit", "kvkk", "campaigns"];
// Rolün kullanamayacağı sekmeler gösterilmez (sunucu da ayrıca 403 döner).
function tabsFor(role: AdminRole): Tab[] {
  if (role === "guide")
    return ALL_TABS.filter((t) => GUIDE_TABS.includes(t[0]));
  if (role === "operations")
    return ALL_TABS.filter((t) => !OWNER_TABS.includes(t[0]));
  return [...ALL_TABS];
}
export function Admin(props: { catalog: Catalog; refreshCatalog: () => void }) {
  // Tarayıcı ve telefon çubuğu panelde siyah tüf rengini alır; çıkınca sitenin rengi geri gelir.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]'),
      previous = meta?.getAttribute("content");
    meta?.setAttribute("content", "#24201D");
    return () => {
      if (previous) meta?.setAttribute("content", previous);
    };
  }, []);
  return (
    <div className="rk-admin">
      <FeedbackProvider>
        <AdminPanel {...props} />
      </FeedbackProvider>
    </div>
  );
}
// Adres çubuğu: /yonetim?sekme=reservations kalıcıdır (yenileme, geri tuşu, paylaşılan bağlantı).
// ref / filtre / yeni / q tek seferlik yönlendirmedir: okunur ve adresten silinir.
type Nav = { n: number; status?: string; flag?: string; create?: boolean; ref?: string; q?: string };
function AdminPanel({
  catalog,
  refreshCatalog,
}: {
  catalog: Catalog;
  refreshCatalog: () => void;
}) {
  const [me, setMe] = useState<AdminMe | null | undefined>(undefined),
    [error, setError] = useState(""),
    [loginNotice, setLoginNotice] = useState(""),
    [params, setParams] = useSearchParams(),
    [nav, setNav] = useState<Nav>({ n: 0 }),
    [moreOpen, setMoreOpen] = useState(false),
    [palette, setPalette] = useState(false),
    [counts, setCounts] = useState<Counts | null>(null),
    [openGroups, setOpenGroups] = useState<string[]>(() => {
      try {
        const v = JSON.parse(localStorage.getItem(NAV_OPEN_KEY) || "[]");
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    }),
    mainRef = useRef<HTMLElement>(null),
    navigate = useNavigate();
  useTableLabels(mainRef);
  const requested = params.get("sekme") || "overview";
  useEffect(() => {
    const ref = params.get("ref"),
      filtre = params.get("filtre"),
      q = params.get("q"),
      create = params.get("yeni") === "1";
    if (!ref && !filtre && !q && !create) return;
    setNav((cur) => ({
      n: cur.n + 1,
      ref: ref || undefined,
      q: q || undefined,
      create,
      ...(filtre?.startsWith("flag:") ? { flag: filtre.slice(5) } : { status: filtre || undefined }),
    }));
    setParams({ sekme: requested }, { replace: true });
  }, [params]);
  const canReceivePush = Boolean(
    me && !me.bootstrap && !me.needs2faSetup && me.user.role !== "guide",
  );
  const openFromNotification = (path: string) => navigate(path);
  // Android uygulamasında giriş yapınca telefon bildirimlere otomatik kaydolur;
  // tarayıcıda yalnız daha önce izin verilmişse kayıt tazelenir (izin sorulmaz).
  useEffect(() => {
    if (canReceivePush) enablePush(openFromNotification, { prompt: false }).catch(() => {});
  }, [canReceivePush]);
  // Tarayıcıdan yüklenebilir uygulama: bildirim ve çevrimdışı sayfa için çalışan.
  useEffect(() => {
    registerAppWorker();
    return onAppNotificationOpen(openFromNotification);
  }, []);
  // Menü rozetleri: onay bekleyen, iptal talebi, yeni talep. Dakikada bir tazelenir.
  const canCount = Boolean(me && !me.needs2faSetup && me.user.role !== "guide");
  useEffect(() => {
    if (!canCount) return;
    const load = () => api<Counts>("/admin/counts").then(setCounts).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [canCount, nav.n, requested]);
  // Ctrl+K / ⌘K veya "/" ile hızlı arama.
  useEffect(() => {
    if (!me || me.needs2faSetup) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName) ||
        (e.target as HTMLElement)?.isContentEditable;
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing && !document.querySelector("dialog[open]"))) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [me]);
  // 401 → giriş ekranı, 2FA_REQUIRED → iki adımlı doğrulama kurulumu.
  function handle(e: unknown) {
    if (e instanceof ApiError && e.status === 401) setMe(null);
    else if (isTwoFactorRequired(e))
      setMe((m) => (m ? { ...m, needs2faSetup: true } : m));
    else setError((e as Error).message);
  }
  async function loadMe() {
    try {
      setMe(await api<AdminMe>("/admin/me"));
      setError("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else handle(e);
    }
  }
  useEffect(() => {
    loadMe();
  }, []);
  // Açılışta oturum kontrolü düşerse 20 saniyede bir kendiliğinden yeniden denenir.
  useEffect(() => {
    if (me !== undefined || !error) return;
    const t = setTimeout(loadMe, 20000);
    return () => clearTimeout(t);
  }, [me, error]);
  async function logout() {
    try {
      await disablePush();
      await post("/admin/logout", {});
    } catch {}
    setMe(null);
    setLoginNotice("");
  }
  if (me === undefined)
    return (
      <div className="app-loading">
        <img src="/images/logo.png" alt="Rota Kars" />
        {error ? (
          // Oturum kontrolü 401 dışında bir hatayla dönerse (ör. "Çok fazla istek")
          // sonsuz bekleme yerine hata ve yeniden deneme gösterilir.
          <>
            <p role="alert">{error}</p>
            <button className="btn" onClick={loadMe}>
              Tekrar dene
            </button>
          </>
        ) : (
          <p>Yönetim paneli hazırlanıyor…</p>
        )}
      </div>
    );
  if (me === null)
    return (
      <AdminLogin
        key={loginNotice}
        initialNotice={loginNotice}
        onLoggedIn={loadMe}
      />
    );
  if (me.needs2faSetup)
    return (
      <ForcedTwoFactor me={me} onEnabled={loadMe} onLogout={logout} />
    );
  const tabs = tabsFor(me.user.role),
    tab =
      requested === "account" || tabs.some((x) => x[0] === requested)
        ? requested
        : tabs[0][0],
    title =
      tab === "account"
        ? "Hesabım"
        : tabs.find((x) => x[0] === tab)?.[1] || "",
    badge = (id: string) =>
      !counts
        ? 0
        : id === "reservations"
          ? counts.pending + counts.cancellationRequests
          : id === "requests"
            ? counts.newRequests
            : 0,
    groups = [...new Set(tabs.map((t) => t[3]))],
    toggleGroup = (g: string) =>
      setOpenGroups((cur) => {
        const next = cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g];
        try {
          localStorage.setItem(NAV_OPEN_KEY, JSON.stringify(next));
        } catch {}
        return next;
      }),
    pick = (id: string, options: Omit<Nav, "n"> = {}) => {
      setNav((cur) => ({ n: cur.n + 1, ...options }));
      if (id !== tab) setParams({ sekme: id });
      setMoreOpen(false);
      setPalette(false);
      window.scrollTo({ top: 0 });
      setError("");
    };
  const key = (id: string) => id + "-" + nav.n;
  return (
    <div className={"admin-shell" + (moreOpen ? " more-open" : "")}>
      <aside className="admin-sidebar" id="admin-more-menu">
        {/* Logo panelin açılış sekmesine döner (siteye değil); yeni sekmede açma çalışmaya devam eder. */}
        <Link
          to={"/yonetim?sekme=" + tabs[0][0]}
          className="admin-wordmark"
          aria-label="Yönetim paneli ana sayfa"
          onClick={(e) => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            pick(tabs[0][0]);
          }}
        >
          ROTA KARS
          <small>Acente yönetimi</small>
        </Link>
        <button className="admin-search-button" onClick={() => setPalette(true)}>
          <Search size={16} />
          <span>Ara veya git…</span>
          <kbd>{/Mac|iPhone/.test(navigator.platform) ? "⌘K" : "Ctrl K"}</kbd>
        </button>
        <nav>
          {groups.map((group) => {
            // İçindeki sekme açıkken grup açık kalır ve başlık düz yazıdır (kapatılamaz).
            const holdsActive = tabs.some((t) => t[3] === group && t[0] === tab),
              collapsible = COLLAPSIBLE_GROUPS.includes(group) && groups.length > 1 && !holdsActive,
              open = !collapsible || openGroups.includes(group);
            return (
            <div className="admin-nav-group" key={group}>
              {groups.length > 1 &&
                (collapsible ? (
                  <h2>
                    <button type="button" className="nav-group-toggle" aria-expanded={open} onClick={() => toggleGroup(group)}>
                      {group}
                      <ChevronDown size={14} className={open ? "open" : ""} aria-hidden="true" />
                    </button>
                  </h2>
                ) : (
                  <h2>{group}</h2>
                ))}
              {open && tabs
                .filter((t) => t[3] === group)
                .map(([id, label, Icon]) => (
                  <button
                    className={tab === id ? "active" : ""}
                    aria-current={tab === id ? "page" : undefined}
                    key={id}
                    onClick={() => pick(id)}
                  >
                    <Icon size={17} />
                    <span>{label}</span>
                    {badge(id) > 0 && (
                      <b className="nav-badge" aria-label={badge(id) + " bekleyen"}>
                        {badge(id)}
                      </b>
                    )}
                  </button>
                ))}
            </div>
            );
          })}
        </nav>
        <div className="admin-user-chip">
          <span className="admin-initials" aria-hidden="true">
            {me.user.name
              .split(/\s+/)
              .map((w) => w[0])
              .slice(0, 2)
              .join("")
              .toLocaleUpperCase("tr-TR")}
          </span>
          <div>
            <strong>{me.user.name}</strong>
            <small>{me.user.roleLabel || ROLE_LABELS[me.user.role]}</small>
          </div>
        </div>
        <button
          className={"text-link" + (tab === "account" ? " active" : "")}
          aria-current={tab === "account" ? "page" : undefined}
          onClick={() => pick("account")}
        >
          <ShieldCheck size={17} />
          Hesabım
        </button>
        <button className="text-link" onClick={logout}>
          <LogOut size={17} />
          Çıkış yap
        </button>
      </aside>
      <main className="admin-main" ref={mainRef}>
        <AppUpdateBanner />
        <InstallBanner />
        <div className="section-heading">
          <div>
            <h1>{title}</h1>
            <p className="admin-date">
              {new Date().toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric", weekday: "long" })}
            </p>
          </div>
          <div className="admin-heading-actions">
            <button
              className="btn btn-outline btn-small admin-mobile-search"
              onClick={() => setPalette(true)}
              aria-label="Ara"
            >
              <Search size={15} />
            </button>
            <button
              className="btn btn-outline btn-small"
              onClick={() => {
                loadMe();
                setNav((cur) => ({ n: cur.n + 1 }));
              }}
            >
              <RefreshCw size={15} />
              Yenile
            </button>
          </div>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {me.bootstrap && (
          <>
            <div className="admin-banner" role="note">
              <TriangleAlert size={18} />
              Paylaşılan parola ile giriş yaptınız. Kendi hesabınızı
              oluşturunca bu parola kapanır.
            </div>
            <FirstOwnerSetup onCreated={loadMe} />
          </>
        )}
        {tab === "account" && (
          <>
            <AdminAccount
              me={me}
              onChanged={loadMe}
              onPasswordChanged={(m) => {
                setMe(null);
                setLoginNotice(m);
              }}
            />
            <PushSettings canReceive={canReceivePush} onOpen={openFromNotification} />
            {!me.bootstrap && <SessionList />}
          </>
        )}
        {tab === "users" && <UserManager key={key("users")} currentId={me.user.id} />}
        {tab === "audit" && <AuditLog key={key("audit")} />}
        {tab === "kvkk" && <KvkkTools />}
        {RELATED[tab] && (
          // Tur ayarları üç sayfaya dağılmış: hangisinin nerede olduğu her sayfanın başında yazar.
          <nav className="related-tabs" aria-label="İlgili sayfalar">
            <span>İlgili:</span>
            {RELATED[tab].map(([id, text]) => (
              <button key={id} type="button" className="text-link" onClick={() => pick(id)}>
                {text}
              </button>
            ))}
          </nav>
        )}
        {tab === "overview" && <Overview key={key("overview")} go={pick} />}
        {tab === "reservations" && (
          <ReservationManager
            key={key("res")}
            catalog={catalog}
            initialStatus={nav.status || ""}
            initialFlag={nav.flag || ""}
            openRef={nav.ref || ""}
            startCreating={Boolean(nav.create)}
          />
        )}
        {tab === "departures" && (
          <DepartureManager
            key={key("dep")}
            catalog={catalog}
            startCreating={Boolean(nav.create)}
            openId={nav.ref || ""}
            onReservation={(ref) => pick("reservations", { ref })}
          />
        )}
        {tab === "services" && (
          <ServiceDesk
            key={key("services")}
            catalog={catalog}
            startCreating={Boolean(nav.create)}
            onReservation={(ref) => pick("reservations", { ref })}
          />
        )}
        {tab === "campaigns" && <CampaignManager key={key("camp")} catalog={catalog} />}
        {tab === "passengers" && <PassengerLists key={key("pax")} catalog={catalog} />}
        {tab === "daily" && (
          <DailyReport
            key={key("daily")}
            catalog={catalog}
            guide={me.user.role === "guide"}
            onReservation={me.user.role === "guide" ? undefined : (ref) => pick("reservations", { ref })}
          />
        )}
        {tab === "finance" && <FinancePanel key={key("fin")} onReservation={(ref) => pick("reservations", { ref })} />}
        {tab === "invoices" && <Invoices key={key("inv")} />}
        {tab === "reports" && <MonthReport key={key("rep")} />}
        {tab === "cancellations" && (
          <CancellationReport key={key("cancel")} onReservation={(ref) => pick("reservations", { ref })} />
        )}
        {tab === "notifications" && <NotificationManager key={key("notif")} />}
        {tab === "requests" && <RequestManager key={key("req")} initialQuery={nav.q || ""} tours={catalog.tours} catalog={catalog} />}
        {tab === "hotels" && <HotelManager key={key("hotels")} />}
        {tab === "articles" && <ArticleManager key={key("articles")} catalog={catalog} />}
        {tab === "interest" && <InterestManager key={key("interest")} onChange={refreshCatalog} />}
        {tab === "reviews" && (
          <>
            <GuestReviews key={key("guest-reviews")} />
            <h2 className="interest-heading">Google yorumları</h2>
            <ReviewAssignments key={key("reviews")} catalog={catalog} />
          </>
        )}
        {tab === "operations" && <TourOperations key={key("ops")} onChange={refreshCatalog} />}
        {tab === "instagram" && <InstagramManager key={key("ig")} catalog={catalog} />}
        {tab === "content" && (
          <ContentManager key={key("content")} catalog={catalog} isOwner={me.user.role === "owner"} onSaved={refreshCatalog} />
        )}
        {tab === "vehicles" && <ServiceVehiclesManager key={key("vehicles")} catalog={catalog} onSaved={refreshCatalog} />}
        {tab === "integrations" && (
          <Integrations catalog={catalog} owner={me.user.role === "owner"} />
        )}
      </main>
      <nav className="admin-tabbar" aria-label="Yönetim menüsü">
        {tabs
          .filter(([id]) => MOBILE_PRIMARY.includes(id))
          .map(([id, label, Icon]) => (
            <button
              key={id}
              className={tab === id && !moreOpen ? "active" : ""}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => pick(id)}
            >
              <span className="tabbar-icon">
                <Icon size={20} />
                {badge(id) > 0 && <b className="nav-badge">{badge(id)}</b>}
              </span>
              <span>{SHORT_LABELS[id] || label}</span>
            </button>
          ))}
        <button
          className={moreOpen || !MOBILE_PRIMARY.includes(tab) ? "active" : ""}
          aria-expanded={moreOpen}
          aria-controls="admin-more-menu"
          onClick={() => setMoreOpen((v) => !v)}
        >
          <span className="tabbar-icon">
            {moreOpen ? <X size={20} /> : <Menu size={20} />}
            {!moreOpen && badge("requests") > 0 && <b className="nav-badge">{badge("requests")}</b>}
          </span>
          <span>Diğer</span>
        </button>
      </nav>
      {palette && (
        <CommandPalette
          tabs={[
            ...tabs.map(([id, label, icon, group]) => ({ id, label, icon, group })),
            { id: "account", label: "Hesabım", icon: ShieldCheck, group: "Hesap" },
          ]}
          canSearch={me.user.role !== "guide"}
          onTab={(id) => pick(id)}
          onReservation={(ref) => pick("reservations", { ref })}
          onRequests={(q) => pick("requests", { q })}
          onClose={() => setPalette(false)}
        />
      )}
    </div>
  );
}
function ReviewAssignments({ catalog }: { catalog: Catalog }) {
  const feedback = useFeedback();
  const [reviews, setReviews] = useState<ReviewsResponse | null>(null);
  const load = () =>
    api<ReviewsResponse>("/admin/reviews").then(setReviews).catch(feedback.error);
  useEffect(() => {
    load();
  }, []);
  return (
    <>
      <p className="muted">
        Yorum metinleri değiştirilmez. İlgili tur eşleşmesini burada
        düzenleyebilirsiniz. Boş seçim yorumu tur sayfalarından çıkarır,
        genel yorumlar alanında korur.
      </p>
      {!reviews ? (
        <p className="admin-empty">Yükleniyor…</p>
      ) : !reviews.reviews.length ? (
        <div className="info-note">
          <MessageSquareText size={22} />
          <div>
            <strong>Google bağlantısı henüz etkin değil.</strong>
            <p>
              Firma işletme erişimi ve Google API bilgileri eklendiğinde
              yorumlar burada listelenir.
            </p>
            <a
              href={catalog.business.mapsUrl}
              target="_blank"
              rel="noreferrer"
              className="text-link"
            >
              Doğru işletmeyi aç <ExternalLink size={13} />
            </a>
          </div>
        </div>
      ) : (
        reviews.reviews.map((r) => (
          <form
            key={r.id}
            className="admin-review"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              try {
                await post("/admin/reviews/assign", {
                  reviewId: r.id,
                  tourIds: f.getAll("tourIds"),
                });
                feedback.ok("Tur eşleşmesi kaydedildi.");
                await load();
              } catch (err) {
                feedback.error(err);
              }
            }}
          >
            <strong>
              {r.author} · {r.rating}/5
            </strong>
            <p>{r.text || "Yalnızca puan"}</p>
            <div className="review-map-options">
              {catalog.tours.map((t) => (
                <label key={t.id}>
                  <input
                    type="checkbox"
                    name="tourIds"
                    value={t.id}
                    defaultChecked={r.tourIds.includes(t.id)}
                  />
                  {t.name}
                </label>
              ))}
            </div>
            <button className="btn btn-small">Eşleştirmeyi kaydet</button>
          </form>
        ))
      )}
    </>
  );
}
type BackupStatus = {
  configured: boolean;
  partial: boolean;
  missing: string[];
  configError: string | null;
  lastSuccessAt: number | null;
  lastSize: number | null;
  lastDocuments: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  stale: boolean;
};
const when = (ms: number) =>
  new Date(ms).toLocaleString("tr-TR", {
    timeZone: "Europe/Istanbul",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
const fileSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} MB`;
// Gece yedeğinin son durumu; sahip elle de yedek alabilir (ilk kurulumda deneme için).
function BackupCard({ owner }: { owner: boolean }) {
  const [s, setS] = useState<BackupStatus | null>(null),
    [busy, setBusy] = useState(false),
    feedback = useFeedback(),
    load = () =>
      api<BackupStatus>("/admin/backup")
        .then(setS)
        .catch(() => setS(null));
  useEffect(() => {
    load();
  }, []);
  async function runNow() {
    setBusy(true);
    try {
      const r = await post<{ size: number; documents: number }>("/admin/backup", {});
      feedback.ok(`Yedek alındı: ${r.documents} kayıt, ${fileSize(r.size)}.`);
      await load();
    } catch (e) {
      feedback.error(e);
    } finally {
      setBusy(false);
    }
  }
  if (!s) return null;
  const failing = s.configured && s.lastError && (!s.lastSuccessAt || (s.lastErrorAt || 0) > s.lastSuccessAt);
  return (
    <article>
      <h3>Gece yedeği</h3>
      {!s.configured ? (
        <span className="status-tag inactive">Kapalı</span>
      ) : failing || s.stale ? (
        <span className="status-tag backup-fail">{failing ? "Son deneme başarısız" : "Gecikmiş"}</span>
      ) : (
        <span className="status-tag status-confirmed">Çalışıyor</span>
      )}
      {!s.configured ? (
        <p>
          {s.configError ||
            (s.partial
              ? `Eksik değişkenler: ${s.missing.join(", ")}.`
              : "Veritabanı her gece 03:00'te şifrelenip ayrı bir depoya yazılır. BACKUP_* değişkenleri tanımlanınca başlar.")}
        </p>
      ) : (
        <>
          <p>
            {s.lastSuccessAt
              ? `Son yedek ${when(s.lastSuccessAt)} · ${s.lastDocuments} kayıt · ${fileSize(s.lastSize || 0)}.`
              : "Henüz yedek alınmadı. İlk yedek bu gece 03:00'te alınır."}{" "}
            Son 7 gün, 4 hafta ve 12 ay saklanır.
          </p>
          {failing && (
            <p className="backup-error" role="alert">
              <strong>Hata ({when(s.lastErrorAt || Date.now())}):</strong> {s.lastError}
            </p>
          )}
        </>
      )}
      {owner && s.configured && (
        <button className="btn btn-small" onClick={runNow} disabled={busy}>
          {busy ? "Yedek alınıyor…" : "Şimdi yedekle"}
        </button>
      )}
    </article>
  );
}
type IntegrationStatus = {
  payment: { enabled: boolean; provider: string | null; test: boolean; simulator: boolean };
  email: { delivery: "resend" | "smtp" | null };
  invoicing?: { configured: boolean; env: string; mode: string };
};
// Bağlantılar: durumlar sunucudaki gerçek ayardan okunur (/admin/integrations).
function Integrations({ catalog, owner }: { catalog: Catalog; owner: boolean }) {
  const [st, setSt] = useState<IntegrationStatus | null>(null),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    api<IntegrationStatus>("/admin/integrations")
      .then(setSt)
      .catch(() => setFailed(true));
  }, []);
  const unknown = failed ? "Durum okunamadı" : "Yükleniyor…";
  const pay = st?.payment,
    mail = st?.email.delivery;
  return (
    <div className="integration-list">
      <BackupCard owner={owner} />
      <article>
        <h3>Sanal POS</h3>
        {!st ? (
          <span className="status-tag inactive">{unknown}</span>
        ) : pay?.enabled && !pay.test ? (
          <span className="status-tag status-confirmed">Canlı · gerçek tahsilat</span>
        ) : pay?.enabled ? (
          <span className="status-tag">{pay.simulator ? "Simülatör" : "Test ortamı"} · gerçek para çekilmez</span>
        ) : (
          <span className="status-tag inactive">Kapalı</span>
        )}
        <p>
          {pay?.enabled
            ? `${pay.provider === "vakifbank" ? "Vakıfbank sanal POS" : "Ödeme sağlayıcısı"} bağlı. Kart bilgisi sitenin formunda alınır, 3D Secure ile bankada doğrulanır; veritabanına yazılmaz. Karta iade rezervasyon kartının İade sekmesinden yapılır.`
            : "Online kartla ödeme kapalı. Müşteriler ön rezervasyon bırakır; tahsilat havale, nakit veya POS ile elle kaydedilir."}
        </p>
      </article>
      <article>
        <h3>E-posta</h3>
        {!st ? (
          <span className="status-tag inactive">{unknown}</span>
        ) : mail ? (
          <span className="status-tag status-confirmed">Gönderiliyor · {mail === "resend" ? "Resend" : "SMTP"}</span>
        ) : (
          <span className="status-tag inactive">Gönderim kapalı</span>
        )}
        <p>
          {mail
            ? "Müşteri ve ekip e-postaları bildirim kuyruğundan otomatik gönderilir; gönderilemeyenler orada yeniden denenir."
            : "E-postalar bildirim kuyruğunda bekler, gönderilmez. Gönderim hizmeti ve site adresi tanımlanınca otomatik gönderim başlar."}{" "}
          SMS bağlantısı yok.
        </p>
      </article>
      <InvoicingSettings owner={owner} />
      <article>
        <h3>Google yorumları</h3>
        <p>
          Google İşletme Profili OAuth bağlantısı veya Places API ile
          etkinleşir. Google anahtarları sunucuda kalır.
        </p>
        <a href={catalog.business.mapsUrl} target="_blank" rel="noreferrer">
          İşletme bağlantısı <ExternalLink size={14} />
        </a>
      </article>
    </div>
  );
}

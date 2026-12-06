import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, post } from "./api";
export type Member = {
  id: string;
  name: string;
  email: string;
  referralCode: string;
  emailVerified: boolean;
  phone: string;
};
export type Coupon = {
  id: string;
  // Eski kuponlarda kind yoktur: yüzde kupon sayılır.
  kind?: "percent" | "amount";
  percent: number;
  // Tutar kuponu (kuruş).
  amount?: number;
  source: string;
  // Sunucu nesne olarak döndürür; çok eski kayıtlarda JSON metni olabilir.
  policy_json?: string | { minTotal?: number; tourIds?: string[] } | null;
  expires_at: number;
  used_reservation: string | null;
};
// Kupon koşulunu güvenle okur. Nesneyi JSON.parse'a vermek sayfayı çökertiyordu
// (Hesabım beyaz kalıyordu); bozuk metin de sessizce yok sayılır.
export function couponPolicy(raw: Coupon["policy_json"]): {
  minTotal?: number;
  tourIds?: string[];
} {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}
export type MemberDashboard = {
  member: Member;
  coupons: Coupon[];
  spin: {
    prize_index: number;
    // Misafir hediyesi e-posta doğrulanana kadar kupona dönüşmez (null).
    coupon_id: string | null;
    prize_json?: { kind: "percent" | "amount"; value: number; weight: number };
    sectors_json?: unknown;
  } | null;
  referrals: { total: number; rewarded: number };
  reservations: {
    reference: string;
    total: number;
    status: string;
    cancellationRequested?: boolean;
    date: string;
    tourId: string;
    tourName?: string;
  }[];
};
type AuthState = {
  member: Member | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};
const MemberContext = createContext<AuthState>({
  member: null,
  loading: true,
  refresh: async () => {},
  logout: async () => {},
});
export function MemberProvider({ children }: { children: ReactNode }) {
  const [member, setMember] = useState<Member | null>(null),
    [loading, setLoading] = useState(true);
  async function refresh() {
    try {
      const data = await api<{ member: Member | null }>("/auth/me");
      setMember(data.member);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    refresh().catch(() => {});
  }, []);
  async function logout() {
    await post("/auth/logout", {});
    setMember(null);
  }
  return (
    <MemberContext.Provider value={{ member, loading, refresh, logout }}>
      {children}
    </MemberContext.Provider>
  );
}
export const useMember = () => useContext(MemberContext);

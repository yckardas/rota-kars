import { BedDouble, Baby, Minus, Plus } from "lucide-react";
import { useLang } from "../lib/i18n";
import { currency } from "../lib/types";
import {
  childUnitPrice,
  roomCapacity,
  type ChildPriceConfig,
  type PartyChoice,
  type RoomPlan,
  type RoomsConfig,
} from "../lib/stay";
// Rezervasyonun yolcu adımında: koltuklu çocuk sayısı ve oda dağılımı. Tur fiyatı
// çift kişilik odada kişi başıdır; fark ve indirimler panelden ayarlanır.
function Stepper({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const { t } = useLang();
  return (
    <div className="stay-stepper">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <div className="stay-stepper-controls">
        <button
          type="button"
          aria-label={t("{label}: azalt", { label })}
          disabled={value <= min}
          onClick={() => onChange(value - 1)}
        >
          <Minus size={15} />
        </button>
        <output aria-live="polite">{value}</output>
        <button
          type="button"
          aria-label={t("{label}: artır", { label })}
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
        >
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}
export function StayPicker({
  rooms,
  childPrice,
  unitPrice,
  count,
  value,
  onChange,
}: {
  rooms?: RoomsConfig;
  childPrice?: ChildPriceConfig;
  unitPrice: number;
  count: number;
  value: PartyChoice;
  onChange: (v: PartyChoice) => void;
}) {
  const { t } = useLang(),
    plan = value.rooms,
    assigned = plan ? roomCapacity(plan) : count,
    setRoom = (key: keyof RoomPlan, n: number) =>
      plan && onChange({ ...value, rooms: { ...plan, [key]: n } });
  return (
    <div
      className="stay-picker"
      role="group"
      aria-labelledby="stay-picker-title"
    >
      <h3 className="contact-heading" id="stay-picker-title">
        {rooms?.enabled ? t("Konaklama ve çocuklar") : t("Çocuk yolcular")}
      </h3>
      {childPrice?.enabled && (
        <>
          <Stepper
            label={t("Koltuklu çocuk ({from}–{to} yaş)", {
              from: childPrice.infantMaxAge + 1,
              to: childPrice.maxAge,
            })}
            hint={t("Çocuk fiyatı {price}", {
              price: currency(childUnitPrice(childPrice, unitPrice)),
            })}
            value={value.childCount || 0}
            min={0}
            max={Math.max(0, count - 1)}
            onChange={(n) => onChange({ ...value, childCount: n })}
          />
          <p className="trip-hint">
            <Baby size={14} />{" "}
            {t(
              "{age} yaş ve altı bebekler koltuk almaz, ücretsizdir; yolcu sayısına eklemeyin.",
              {
                age: childPrice.infantMaxAge,
              },
            )}
          </p>
        </>
      )}
      {rooms?.enabled && plan && (
        <>
          <p className="trip-hint">
            <BedDouble size={14} />{" "}
            {t("Fiyat çift kişilik odada kişi başıdır.")}
            {rooms.single > 0 &&
              " " +
                t("Tek kişilik odada {amount} fark alınır.", {
                  amount: currency(rooms.single),
                })}
            {rooms.triple > 0 &&
              " " +
                t("Üç kişilik odada kişi başı {amount} indirim.", {
                  amount: currency(rooms.triple),
                })}
          </p>
          <Stepper
            label={t("Çift kişilik oda")}
            value={plan.double}
            min={0}
            max={Math.floor(count / 2)}
            onChange={(n) => setRoom("double", n)}
          />
          <Stepper
            label={t("Üç kişilik oda")}
            value={plan.triple}
            min={0}
            max={Math.floor(count / 3)}
            onChange={(n) => setRoom("triple", n)}
          />
          <Stepper
            label={t("Tek kişilik oda")}
            hint={
              rooms.single > 0
                ? t("+{amount} oda başı", { amount: currency(rooms.single) })
                : undefined
            }
            value={plan.single}
            min={0}
            max={count}
            onChange={(n) => setRoom("single", n)}
          />
          <p
            className={"stay-check" + (assigned === count ? " ok" : "")}
            role="status"
          >
            {assigned === count
              ? t("{n} yolcunun hepsi odalara yerleşti.", { n: count })
              : assigned < count
                ? t("{n} yolcu daha bir odaya yerleşmeli.", {
                    n: count - assigned,
                  })
                : t("Odalar yolcu sayısından {n} kişi fazla.", {
                    n: assigned - count,
                  })}
          </p>
        </>
      )}
    </div>
  );
}

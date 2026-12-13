import { formatDate } from "../../lib/dates";
import type { PaymentFrequency } from "../../lib/loanTypes";

export const PAYMENT_PERIODS: Record<PaymentFrequency, string> = {
  monthly: "Monthly",
  semimonthly: "Twice a month",
  biweekly: "Every two weeks",
  weekly: "Weekly",
};

export const annualRate = (rate: string) => `${rate.includes(".") ? rate.replace(/0+$/, "").replace(/\.$/, "") : rate}%`;

export function payoffMonth(day: string | null) {
  return formatDate(day).replace(/ \d{1,2}, /, " ");
}

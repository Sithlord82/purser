import { formatDate } from "../lib/dates";
import { formatMoney, moneySign, typographicMinus } from "../lib/money";

export function transactionLabel(payee: string, amount: string | null, date: string, currency?: string | null) {
  const money = formatMoney(amount, { currency, signDisplay: moneySign(amount) > 0 ? "always" : "auto" });
  return `Transaction · ${payee} · ${typographicMinus(money)} · ${formatDate(date)}`;
}

export function budgetLineLabel(category: string, period: string) {
  return `Budget line · ${category} · ${period}`;
}

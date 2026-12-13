import { queryOptions } from "@tanstack/react-query";
import { api, errorDetail } from "./api";
import type { RateInput, TermsInput, WhatIfQuery } from "./loanTypes";

const termsPath = "/accounts/{account_id}/loan-terms";
const ratesPath = "/accounts/{account_id}/loan-terms/rates";
const accountPath = (id: string) => ({ account_id: id });

export const loanTermsKey = (id: string) => ["loan-terms", id] as const;
// Payoff follows the same register, sync and schedule invalidations as forecast.
export const loanPayoffKey = (id: string) => ["forecast", "loan-payoff", id] as const;

export function loanTermsQuery(id: string) {
  return queryOptions({
    queryKey: loanTermsKey(id),
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET(termsPath, { params: { path: accountPath(id) }, signal });
      if (error) throw new Error(errorDetail(error));
      return data ?? null;
    },
  });
}

export function loanPayoffQuery(id: string, day: string, query?: WhatIfQuery, baselineRevision: number | null = null) {
  return queryOptions({
    queryKey: [...loanPayoffKey(id), day, query ?? null, baselineRevision],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET("/accounts/{account_id}/payoff", {
        params: { path: accountPath(id), ...(query && { query }) },
        signal,
      });
      if (error) throw new Error(errorDetail(error));
      return data ?? null;
    },
  });
}

export async function saveLoanTerms(id: string, body: TermsInput) {
  const { data, error } = await api.PUT(termsPath, { params: { path: accountPath(id) }, body });
  if (error) throw new Error(errorDetail(error));
  return data;
}

export async function deleteLoanTerms(id: string) {
  const { error } = await api.DELETE(termsPath, { params: { path: accountPath(id) } });
  if (error) throw new Error(errorDetail(error));
}

export async function saveLoanRate(id: string, body: RateInput) {
  const { error } = await api.POST(ratesPath, { params: { path: accountPath(id) }, body });
  if (error) throw new Error(errorDetail(error));
}

export async function deleteLoanRate(id: string, effective_on: string) {
  const { error } = await api.DELETE(ratesPath, { params: { path: accountPath(id), query: { effective_on } } });
  if (error) throw new Error(errorDetail(error));
}

import type { components, paths } from "../api/schema";

type Schemas = components["schemas"];

export type TermsInput = Schemas["TermsInput"];
export type TermsOut = Schemas["TermsOut"];
export type LoanKind = TermsOut["kind"];
export type PaymentFrequency = TermsOut["payment_frequency"];
export type InterestMethod = TermsOut["interest_method"];
export type RateInput = Schemas["RateInput-Input"];
export type RatePeriod = Schemas["RateInput-Output"];

export type PayoffOut = Schemas["PayoffOut"];
export type PayoffCurve = Schemas["Curve"];
export type LoanPoint = Schemas["Point"];
export type ComparisonRow = Schemas["ComparisonRow"];
export type WhatIfQuery = NonNullable<paths["/accounts/{account_id}/payoff"]["get"]["parameters"]["query"]>;

// Conferência por cliente (redesign 18/12/2026): the situation of each client, the parts of the month, the
// numbers on top and the order of the list. The logic lives in @effinance/shared (19/12/2026) so the PDF
// made by the API lists the same clients in the same order as the screen.
export {
  clientSituation,
  clientTotalsSummary,
  conferenciaRows,
  dueDatesLabel,
  monthParts,
  nextClientTotalsSort,
  parseClientTotalsSort,
  situationLabel,
  CLIENT_TOTALS_FILTER_LABELS,
  CLIENT_TOTALS_FILTERS,
  CLIENT_TOTALS_SORT_FIELDS,
  CLIENT_TOTALS_SORT_LABELS,
  DEFAULT_CLIENT_TOTALS_SORT,
  type ClientSituation,
  type ClientTotalsFilter,
  type ClientTotalsItem,
  type ClientTotalsSort,
  type ClientTotalsSortField,
  type ClientTotalsSummary,
  type MonthParts,
} from '@effinance/shared';

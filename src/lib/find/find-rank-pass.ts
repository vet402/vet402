// 読んだ掲載の束を、1 つの窓について並べて確かめる（find-handler が 30 日と、0 件の時だけ 90 日で呼ぶ）。入口: runFindRankPass、findMayUseFallbackWindow。
import type { FindListing } from "@/lib/find/reads";
import { rankFindAlternatives, type ProtectFindRanking } from "@/lib/find/rank";
import { fitInputFirst } from "@/lib/find/input-fit";
import {
  checkedReadCap,
  pickChecked,
  readChecks,
  withoutBlocked,
  type FindRowsChecker,
  type RankWithout,
} from "@/lib/find/find-checks";
import {
  filterFindListingsByProtectTerms,
  findListingVerdict,
  ProtectTermsFindUnavailableError,
  type ProtectTermsFindPreview,
} from "@/lib/protect-terms/find-filter";
import { payPickOf, payWithSummary, rankPayable, readPayWithRecords, type PayWith, type PayWithReader, type PlainGetRankOpts, type PayWithRecord } from "@/lib/find/pay-with";
import type { LeftOutCounts } from "@/lib/find/call-filter";
import type { ParsedJob } from "@/lib/find/terms";
import type { CallFilterActive } from "@/lib/find/call-filter";
import { rankListingMaxUsd } from "@/lib/find/max-usd-listing";
import { PAY_WITH_PRICE_NOTE } from "@/lib/find/price-usd";
import type { DeclaredSchemaReader, ListingDetailReader } from "@/lib/find/declared-schema-read";
import { listingDetailsOrEmpty, readDeclaredSchemas, readListingDetails } from "@/lib/find/declared-schema-read";
import { FIND_WINDOW_DAYS } from "@/lib/find/rank";
import type { Db } from "@/lib/find/reads";

export type FindRankPassResult = {
  rankedList: FindListing[];
  picked: Awaited<ReturnType<typeof readChecks<ReturnType<typeof pickChecked>>>> | null;
  ranked: ReturnType<typeof rankFindAlternatives> | { alternatives: FindListing[]; dropped: { noPaidTest: number; lowRate: number; sameUrl: number } };
  payRecords: ReadonlyMap<string, PayWithRecord> | null;
  payWithTop: Record<string, unknown>;
  callFilterTop: Record<string, unknown>;
  fitCount: number;
  left: { notPayable?: number; leftOut?: LeftOutCounts };
  protectPreviews: Map<string, ProtectTermsFindPreview>;
  protectFilterEmpty: boolean;
  asOf: string;
};

export async function runFindRankPass(input: {
  pool: FindListing[];
  asOf: string;
  excludeUrl: string | null;
  job: ParsedJob;
  cap: number;
  payWith: PayWith | null;
  callFilter: CallFilterActive | null;
  protectRanking: ProtectFindRanking | null;
  termsFilterActive: boolean;
  checker: FindRowsChecker | null;
  askedFor: string | null;
  optionsShortRule: boolean;
  emptyCallFilter: Record<string, unknown>;
  db: Db | null;
  depsPayWithRecords?: PayWithReader;
  depsDeclaredSchemas?: DeclaredSchemaReader;
  depsListingDetails?: ListingDetailReader;
  depsCheckDeadlineMs?: number;
  payWindowDays?: number;
}): Promise<FindRankPassResult> {
  const {
    pool,
    asOf,
    excludeUrl,
    job,
    cap,
    payWith,
    callFilter,
    protectRanking,
    termsFilterActive,
    checker,
    askedFor,
    optionsShortRule,
    emptyCallFilter,
    db,
    depsPayWithRecords,
    depsDeclaredSchemas,
    depsListingDetails,
    depsCheckDeadlineMs,
    payWindowDays = FIND_WINDOW_DAYS,
  } = input;
  const askedNetwork = payWith?.network ?? null;
  const readCap = termsFilterActive ? pool.length : checker ? checkedReadCap(cap) : cap;
  const listingMaxOnly = callFilter?.listingPriceOnly === true && payWith === null;
  let ranked = payWith || listingMaxOnly ? null : rankFindAlternatives(pool, excludeUrl, readCap, job, protectRanking);
  let rankWithout: RankWithout = (blocked) =>
    rankFindAlternatives(withoutBlocked(pool, blocked), excludeUrl, readCap, job, protectRanking).alternatives;
  let payRecords: ReadonlyMap<string, PayWithRecord> | null = null;
  let payWithTop: Record<string, unknown> = {};
  let callFilterTop: Record<string, unknown> = emptyCallFilter;
  let fitCount = 0;
  let left: { notPayable?: number; leftOut?: LeftOutCounts } = {};
  if (listingMaxOnly && callFilter) {
    const reader: ListingDetailReader =
      depsListingDetails ??
      ((ids, days = FIND_WINDOW_DAYS) => (db ? readListingDetails(db, ids, days) : Promise.resolve(new Map())));
    const details = await listingDetailsOrEmpty(
      (ids) => reader(ids, payWindowDays),
      [...new Set(pool.map((s) => s.observatoryId))],
    );
    const out = rankListingMaxUsd(pool, {
      excludeUrl,
      job,
      protectRanking,
      cap: readCap,
      callFilter,
      details,
    });
    ranked = { alternatives: out.alternatives, dropped: { noPaidTest: 0, lowRate: 0, sameUrl: 0 } };
    fitCount = out.fitCount;
    left = { leftOut: out.leftOut };
    callFilterTop = {
      max_usd: callFilter.maxUsd,
      left_out: out.leftOut,
      ...(optionsShortRule ? { kept: out.kept } : {}),
    };
    const maxOpts = { excludeUrl, job, protectRanking, cap: readCap, callFilter, details };
    rankWithout = (blocked) =>
      blocked.size === 0 ? out.alternatives : rankListingMaxUsd(withoutBlocked(pool, blocked), maxOpts).alternatives;
  } else if (payWith) {
    const reader: PayWithReader =
      depsPayWithRecords ??
      ((ids, pw) => {
        if (!db) throw new Error("find: DATABASE_URL is not configured");
        return readPayWithRecords(db, ids, pw, payWindowDays);
      });
    let plainGetOpt: PlainGetRankOpts | null = null;
    if (callFilter) {
      const schemaReader: DeclaredSchemaReader =
        depsDeclaredSchemas ??
        ((ids) => {
          if (!db) throw new Error("find: DATABASE_URL is not configured");
          return readDeclaredSchemas(db, ids);
        });
      const schemaMap = callFilter.call ? await schemaReader([...new Set(pool.map((s) => s.observatoryId))]) : new Map<string, unknown>();
      plainGetOpt = {
        callFilter,
        schemaFor: (id: string) => schemaMap.get(id),
      };
    }
    const payOpts = {
      excludeUrl,
      job,
      protectRanking,
      cap: readCap,
      payWith,
      reader,
      plainGet: plainGetOpt,
    };
    const out = await rankPayable(pool, payOpts);
    rankWithout = async (blocked) =>
      blocked.size === 0
        ? out.alternatives
        : (await rankPayable(withoutBlocked(pool, blocked), { ...payOpts, reader: async () => out.records })).alternatives;
    payRecords = out.records;
    ranked = { alternatives: out.alternatives, dropped: { noPaidTest: 0, lowRate: 0, sameUrl: 0 } };
    fitCount = out.payable + out.notPayable;
    payWithTop = { pay_with: { ...payWithSummary(payWith, out.payable, out.notPayable), ...(optionsShortRule ? { price_note: PAY_WITH_PRICE_NOTE } : {}) } };
    left = { notPayable: out.notPayable, ...(callFilter ? { leftOut: out.leftOut } : {}) };
    if (callFilter) {
      callFilterTop = { ...(callFilter.call ? { call: callFilter.call } : {}), max_usd: callFilter.maxUsd, left_out: out.leftOut, ...(optionsShortRule ? { kept: out.kept } : {}) };
    }
  }
  const pay = payPickOf(payWith, payRecords, askedFor);
  let protectPreviews = new Map<string, ProtectTermsFindPreview>();
  let protectFilterEmpty = false;
  if (termsFilterActive && ranked) {
    const ordered = ranked.alternatives;
    const rowsForCheck = ordered.map((s) => ({
      observatoryId: s.observatoryId,
      url: s.url,
      method: s.method,
      network: s.network,
    }));
    const checks = checker && rowsForCheck.length > 0 ? await checker(rowsForCheck, askedNetwork) : null;
    const filtered = await filterFindListingsByProtectTerms(
      ordered,
      Date.now(),
      (s) => findListingVerdict(checks?.get(s.observatoryId) ?? null),
      askedNetwork,
    );
    if (!filtered.ok) {
      if (filtered.kind === "unavailable") throw new ProtectTermsFindUnavailableError();
      protectFilterEmpty = filtered.kind === "empty";
      ranked = { ...ranked, alternatives: [] };
    } else {
      protectPreviews = filtered.previews;
      ranked = { ...ranked, alternatives: filtered.listings };
    }
    const afterTerms = ranked.alternatives;
    rankWithout =
      payWith !== null
        ? async (blocked) =>
            blocked.size === 0 ? afterTerms : fitInputFirst(askedFor, withoutBlocked(afterTerms, blocked), pay)
        : (blocked) => fitInputFirst(askedFor, withoutBlocked(afterTerms, blocked), pay);
  }
  const picked = checker ? await readChecks(() => pickChecked(async (blocked) => fitInputFirst(askedFor, await rankWithout(blocked), pay), cap, checker, pay), depsCheckDeadlineMs) : null;
  const rankedList = picked ? picked.rows : fitInputFirst(askedFor, ranked!.alternatives, pay);
  return {
    rankedList,
    picked,
    ranked: ranked!,
    payRecords,
    payWithTop,
    callFilterTop,
    fitCount,
    left,
    protectPreviews,
    protectFilterEmpty,
    asOf,
  };
}

/** 90 日の読みに足す掲載。30 日の中で試した掲載は入れない（新しい失敗を、古い配達で戻さない）。 */
export function triedOnlyBefore30Days(listings: readonly FindListing[], fetchedAt: string): FindListing[] {
  const freshFrom = Date.parse(fetchedAt) - FIND_WINDOW_DAYS * 86_400_000;
  return listings.filter((s) => s.lastAttemptAt !== null && Date.parse(s.lastAttemptAt) <= freshFrom);
}

export function findMayUseFallbackWindow(
  optionsShortRule: boolean,
  basis: string,
  payWith: PayWith | null,
  callFilter: CallFilterActive | null,
  discoveryFilterActive: boolean,
  excludedBlock: number | undefined,
  phraseJob: boolean,
  rankedListLength: number,
): boolean {
  if (rankedListLength > 0) return false;
  if (!optionsShortRule || basis !== "q") return false;
  if (payWith || callFilter) return false;
  if (discoveryFilterActive) return false;
  if (excludedBlock) return false;
  if (phraseJob) return false;
  return true;
}
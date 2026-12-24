import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { syncBlocky402Discovery, syncBlocky402TestnetDiscovery } from "@/lib/observatory/blocky402-discovery";
import { syncCeloDiscovery } from "@/lib/observatory/celo-discovery";
import { syncSellerWellKnown } from "@/lib/observatory/seller-well-known";
import { sync402IndexDiscovery } from "@/lib/observatory/402index-discovery";
import { syncUsebuyCatalog } from "@/lib/observatory/usebuy-catalog";
import { syncIncentivDiscovery } from "@/lib/observatory/incentiv-discovery";
import { syncRail402Discovery } from "@/lib/observatory/rail402-discovery";
import { syncCelo8004Registrations } from "@/lib/observatory/celo-8004-registrations";
import { syncCircleDiscovery } from "@/lib/observatory/circle-discovery";
import { syncMppDirectory } from "@/lib/observatory/mpp-directory";
import { syncOperatorListings } from "@/lib/observatory/operator-sync";
import { syncPaySkillsListings } from "@/lib/observatory/pay-skills-sync";
import { refreshSolanaDiscoveryPayees } from "@/lib/settlements/discovery-payees";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

// The catalog-side jobs that used to run inside /api/cron/catalog-sync (moved 2026-10-07 so the
// Bazaar fetch there gets the function's time): the PayAI discovery payees for the settlement index,
// and Tempo's MPP directory (source = mpp_directory). Circle's x402 discovery (source = circle_discovery)
// runs here too, after MPP (2026-10-26). No new cron. Each failure is logged and reported; none
// blocks the others. Circle's own fetch deadline is 60s, inside this function's 300s.
// The operator list (source = operator, src/lib/observatory/operator-listings.ts) runs after Circle
// (2026-11-22): sellers vet402 adds itself. No fetch, the list is in the repo.
// Blocky402's Hedera discovery (source = blocky402_discovery) runs after Circle (2026-11-27); its testnet
// list is kept as a count snapshot only (source = blocky402_testnet_discovery), not as listings.
// Celo facilitator discovery (source = celo_discovery) runs after Blocky402 (2026-12-09); mainnet only.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  let discoveryPayees: unknown = null;
  try {
    discoveryPayees = await refreshSolanaDiscoveryPayees();
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.discovery-payees", error);
    discoveryPayees = { error: "discovery_payees_failed" };
  }
  let mppDirectory: unknown = null;
  try {
    const m = await syncMppDirectory();
    mppDirectory = { totalCount: m.totalCount, fetchedCount: m.fetchedCount, complete: m.complete, upserted: m.upserted, skipped: m.skipped, delisted: m.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.mpp-directory", error);
    mppDirectory = { error: "mpp_directory_failed" };
  }
  let circleDiscovery: unknown = null;
  try {
    const c = await syncCircleDiscovery();
    circleDiscovery = { totalCount: c.totalCount, fetchedCount: c.fetchedCount, complete: c.complete, upserted: c.upserted, skipped: c.skipped, delisted: c.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.circle-discovery", error);
    circleDiscovery = { error: "circle_discovery_failed" };
  }
  let blocky402Discovery: unknown = null;
  try {
    const b = await syncBlocky402Discovery();
    blocky402Discovery = { totalCount: b.totalCount, fetchedCount: b.fetchedCount, complete: b.complete, upserted: b.upserted, skipped: b.skipped, delisted: b.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.blocky402-discovery", error);
    blocky402Discovery = { error: "blocky402_discovery_failed" };
  }
  let blocky402TestnetDiscovery: unknown = null;
  try {
    blocky402TestnetDiscovery = await syncBlocky402TestnetDiscovery();
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.blocky402-testnet-discovery", error);
    blocky402TestnetDiscovery = { error: "blocky402_testnet_discovery_failed" };
  }
  let celoDiscovery: unknown = null;
  try {
    const celo = await syncCeloDiscovery();
    celoDiscovery = { totalCount: celo.totalCount, fetchedCount: celo.fetchedCount, complete: celo.complete, upserted: celo.upserted, skipped: celo.skipped, delisted: celo.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.celo-discovery", error);
    celoDiscovery = { error: "celo_discovery_failed" };
  }
  // Sellers' own /.well-known/x402 (source = seller_well_known) runs after Celo (2026-12-10).
  let sellerWellKnown: unknown = null;
  try {
    const wk = await syncSellerWellKnown();
    sellerWellKnown = { totalCount: wk.totalCount, fetchedCount: wk.fetchedCount, complete: wk.complete, upserted: wk.upserted, skipped: wk.skipped, delisted: wk.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.seller-well-known", error);
    sellerWellKnown = { error: "seller_well_known_failed" };
  }
  let index402Discovery: unknown = null;
  try {
    const ix = await sync402IndexDiscovery();
    index402Discovery = {
      totalCount: ix.totalCount,
      fetchedCount: ix.fetchedCount,
      complete: ix.complete,
      upserted: ix.upserted,
      skipped: ix.skipped,
      delisted: ix.events.filter((e) => e.eventType === "delisted").length,
    };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.402index-discovery", error);
    index402Discovery = { error: "402index_discovery_failed" };
  }
  let usebuyCatalog: unknown = null;
  try {
    const ub = await syncUsebuyCatalog();
    usebuyCatalog = {
      totalCount: ub.totalCount,
      fetchedCount: ub.fetchedCount,
      complete: ub.complete,
      upserted: ub.upserted,
      skipped: ub.skipped,
      delisted: ub.events.filter((e) => e.eventType === "delisted").length,
      ghostDelisted: ub.ghostDelisted,
    };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.usebuy-catalog", error);
    usebuyCatalog = { error: "usebuy_catalog_failed" };
  }
  let operatorListings: unknown = null;
  try {
    const o = await syncOperatorListings();
    operatorListings = { totalCount: o.totalCount, complete: o.complete, upserted: o.upserted, skipped: o.skipped, delisted: o.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.operator-listings", error);
    operatorListings = { error: "operator_listings_failed" };
  }
  let paySkillsListings: unknown = null;
  try {
    const p = await syncPaySkillsListings();
    paySkillsListings = { totalCount: p.totalCount, complete: p.complete, upserted: p.upserted, skipped: p.skipped, delisted: p.events.filter((e) => e.eventType === "delisted").length };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.pay-skills-listings", error);
    paySkillsListings = { error: "pay_skills_listings_failed" };
  }
  let incentivDiscovery: unknown = null;
  try {
    const inc = await syncIncentivDiscovery();
    incentivDiscovery = {
      totalCount: inc.totalCount,
      fetchedCount: inc.fetchedCount,
      complete: inc.complete,
      upserted: inc.upserted,
      skipped: inc.skipped,
      delisted: inc.events.filter((e) => e.eventType === "delisted").length,
    };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.incentiv-discovery", error);
    incentivDiscovery = { error: "incentiv_discovery_failed" };
  }
  let rail402Discovery: unknown = null;
  try {
    const r = await syncRail402Discovery();
    rail402Discovery = {
      totalCount: r.totalCount,
      fetchedCount: r.fetchedCount,
      complete: r.complete,
      upserted: r.upserted,
      skipped: r.skipped,
      delisted: r.events.filter((e) => e.eventType === "delisted").length,
    };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.rail402-discovery", error);
    rail402Discovery = { error: "rail402_discovery_failed" };
  }
  let celo8004Registration: unknown = null;
  try {
    const c8 = await syncCelo8004Registrations();
    celo8004Registration = {
      totalCount: c8.totalCount,
      fetchedCount: c8.fetchedCount,
      complete: c8.complete,
      upserted: c8.upserted,
      skipped: c8.skipped,
      delisted: c8.events.filter((e) => e.eventType === "delisted").length,
    };
  } catch (error) {
    logServerErrorSafe("cron.catalog-sync-aux.celo-8004-registration", error);
    celo8004Registration = { error: "celo_8004_registration_failed" };
  }
  return NextResponse.json({ ok: true, discoveryPayees, mppDirectory, circleDiscovery, blocky402Discovery, blocky402TestnetDiscovery, celoDiscovery, sellerWellKnown, index402Discovery, usebuyCatalog, operatorListings, paySkillsListings, incentivDiscovery, rail402Discovery, celo8004Registration });
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);

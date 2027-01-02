// find が読む用途の閉じた表（2026-12-27）。ask は仕事の文の語、path は URL の道の語、describes は売り手の説明の式、not_path は道にあれば外す語。

export type UseTopic = {
  ask: readonly string[];
  path: readonly string[];
  describes: string;
  not_path: readonly string[];
  /** 道の語としては広すぎる語。path の語が無くこの語だけで当たった時は、describes に加えて says に当たり、unless に当たらない説明だけ。 */
  broad?: { path: readonly string[]; says: RegExp; unless: RegExp };
};

export const USE_TOPICS: Readonly<Record<string, UseTopic>> = {
 "bitcoin price": {
  "ask": [
   "bitcoin_price",
   "btc_price",
   "price_of_bitcoin",
   "price_of_btc"
  ],
  "path": [
   "btc_price",
   "bitcoin_price",
   "crypto_price",
   "crypto_prices",
   "price_token"
  ],
  "describes": "price",
  "not_path": []
 },
 "bonding curve": {
  "ask": [
   "bonding_curve",
   "bonding_curves",
   "pump_fun",
   "pumpfun",
   "pumpdotfun"
  ],
  "path": [
   "bonding_curve",
   "pumpdotfun",
   "pumpfun",
   "pump_fun"
  ],
  "describes": "bonding curve|pump.?fun",
  "not_path": []
 },
 "chat model": {
  "ask": [
   "llm",
   "chat_completion",
   "chat_completions",
   "llm_chat"
  ],
  "path": [
   "chat_completions",
   "chat",
   "llm"
  ],
  "describes": "chat completion|llm",
  "not_path": [
   "status"
  ]
 },
 "company": {
  "ask": [
   "company_info",
   "company_information",
   "company_profile",
   "company_data",
   "company_lookup",
   "company_search",
   "company_details",
   "company",
   "companies"
  ],
  "path": [
   "company",
   "companies"
  ],
  "describes": "compan(y|ies)\\b",
  "not_path": [
   "jobs",
   "stack",
   "tech",
   "domain",
   "procurement",
   "changes",
   "contract",
   "business_days"
  ]
 },
 "company financials": {
  "ask": [
   "company_financials",
   "financials",
   "income_statement",
   "balance_sheet",
   "cash_flow",
   "10_k",
   "10_q",
   "fundamental"
  ],
  "path": [
   "company_financials",
   "company-financials",
   "edgar_company_facts",
   "edgar-company-facts",
   "sec_edgar_xbrl",
   "xbrl",
   "financial_document"
  ],
  "describes": "income statement|balance sheet|cash flow|company financial|fundamental|10-k|10-q|xbrl.{0,40}financial",
  "not_path": [
   "wallet",
   "balance",
   "token",
   "stock_quote",
   "stock_price",
   "stock",
   "filings",
   "sec_filings",
   "edgar_13f",
   "ipo"
  ]
 },
 "crypto price": {
  "ask": [
   "crypto_price",
   "crypto_prices",
   "coin_price",
   "coin_prices",
   "cryptocurrency_price",
   "cryptocurrency_prices"
  ],
  "path": [
   "crypto_price",
   "crypto_prices",
   "prices_crypto",
   "coin_price",
   "price_token",
   "token_price",
   "token_prices"
  ],
  "describes": "price",
  "not_path": []
 },
 "cve": {
  "ask": [
   "cve",
   "vulnerability",
   "vulnerabilities"
  ],
  "path": [
   "cve",
   "vulnerability",
   "vulnerabilities"
  ],
  "describes": "cve|vulnerabilit",
  "not_path": []
 },
 "dns": {
  "ask": [
   "dns"
  ],
  "path": [
   "dns"
  ],
  "describes": "dns",
  "not_path": []
 },
 "domain": {
  "ask": [
   "domain",
   "domains",
   "whois",
   "rdap"
  ],
  "path": [
   "domain",
   "domains",
   "whois",
   "rdap"
  ],
  "describes": "domain",
  "not_path": [
   "backlinks",
   "stats",
   "stack",
   "mailbox",
   "agent"
  ]
 },
 "email check": {
  "ask": [
   "email_verification",
   "email_validation",
   "verify_email",
   "validate_email",
   "email_check",
   "check_email",
   "email"
  ],
  "path": [
   "verify_email",
   "email_verify",
   "validate_email",
   "email_validate",
   "email",
   "email_verification",
   "email_validation"
  ],
  "describes": "email.{0,80}(check|verif|valid|deliverab|disposable|preflight)|(check|verif|valid|deliverab|detect).{0,80}email",
  "not_path": [
   "thread",
   "finder",
   "security",
   "auth",
   "reputation"
  ]
 },
 "ethereum price": {
  "ask": [
   "ethereum_price",
   "eth_price",
   "ether_price",
   "price_of_ethereum",
   "price_of_eth"
  ],
  "path": [
   "eth_price",
   "ethereum_price",
   "crypto_price",
   "crypto_prices",
   "price_token"
  ],
  "describes": "price",
  "not_path": []
 },
 "exchange rate": {
  "ask": [
   "exchange_rate",
   "exchange_rates",
   "fx_rate",
   "fx",
   "forex",
   "currency",
   "currency_conversion",
   "currency_converter"
  ],
  "path": [
   "fx",
   "forex",
   "exchange_rate",
   "exchange_rates",
   "currency",
   "fx_rate"
  ],
  "describes": "exchange.?rate|foreign exchange|forex|fx\\b|currenc(y|ies).{0,80}(rate|conver)|(rate|conver).{0,80}currenc",
  "not_path": []
 },
 "flight status": {
  "ask": [
   "flight_status",
   "flight_tracker",
   "flight_tracking"
  ],
  "path": [
   "flight_status",
   "flights_status",
   "flight"
  ],
  "describes": "flight status|flight tracker",
  "not_path": []
 },
 "funding rate": {
  "ask": [
   "funding_rate",
   "funding_rates"
  ],
  "path": [
   "funding",
   "funding_rate",
   "funding_rates"
  ],
  "describes": "funding rate",
  "not_path": []
 },
 "gas price": {
  "ask": [
   "gas",
   "gas_price",
   "gas_prices",
   "gas_fee",
   "gas_fees"
  ],
  "path": [
   "gas"
  ],
  "describes": "gas price|gas fee|gwei|transaction cost|gas estimate|network fee",
  "not_path": [
   "drop"
  ]
 },
 "geocode": {
  "ask": [
   "geocode",
   "geocoding",
   "coordinates_of"
  ],
  "path": [
   "geocode",
   "geocoding",
   "geocode_place"
  ],
  "describes": "latitude|lat\\b|coordinate",
  "not_path": []
 },
 "holiday": {
  "ask": [
   "holiday",
   "holidays",
   "bank_holiday"
  ],
  "path": [
   "holidays",
   "bank_holidays",
   "holiday"
  ],
  "describes": "holiday",
  "not_path": []
 },
 "iban": {
  "ask": [
   "iban"
  ],
  "path": [
   "iban"
  ],
  "describes": "iban",
  "not_path": []
 },
 "image generation": {
  "ask": [
   "image_generation",
   "image_generator",
   "image_creation",
   "text_to_image",
   "picture_generation",
   "generate_image",
   "generate_images",
   "generate_an_image",
   "generate_picture",
   "generate_pictures",
   "generate_a_picture",
   "create_image",
   "create_images",
   "create_an_image",
   "create_picture",
   "create_pictures",
   "create_a_picture",
   "make_image",
   "make_images",
   "make_an_image",
   "make_picture",
   "make_pictures",
   "make_a_picture"
  ],
  "path": [
   "generate_image",
   "image_generate",
   "images_generations",
   "image_generation",
   "text_to_image",
   "imagine_image",
   "generate"
  ],
  "describes": "generat(e|es|ing|ion|or).{0,80}(image|picture)|(image|picture)s? generat|image model|text.?to.?image",
  "not_path": [
   "styles",
   "video"
  ]
 },
 "instagram": {
  "ask": [
   "instagram"
  ],
  "path": [
   "instagram"
  ],
  "describes": "instagram",
  "not_path": []
 },
 "ip address": {
  "ask": [
   "ip_address",
   "ip_lookup",
   "ip_geolocation",
   "geoip"
  ],
  "path": [
   "ip",
   "ip_lookup",
   "ip_geo",
   "geoip",
   "ip_intel"
  ],
  "describes": "ip address|ipv4|ipv6",
  "not_path": []
 },
 "jobs": {
  "ask": [
   "jobs",
   "job_listings",
   "job_postings",
   "job_search"
  ],
  "path": [
   "jobs"
  ],
  "describes": "job",
  "not_path": []
 },
 "liquidity pool": {
  "ask": [
   "liquidity_pool",
   "liquidity_pools",
   "trending_pool",
   "trending_pools",
   "top_pools",
   "hot_pools",
   "dex_pool",
   "dex_pools"
  ],
  "path": [
   "dex_pool",
   "dex-pool",
   "liquidity_pool",
   "token_liquidity",
   "dex-pool-liquidity",
   "dex_pools",
   "liquidity_pools",
   "trending_pools",
   "top_pools",
   "hot_pools",
   "pools_trending",
   "pools_top",
   "pools_hot"
  ],
  "describes": "liquidity pool|dex pool|trending.{0,20}pool|\\b(top|hot)\\b.{0,20}\\bpools?\\b|\\bpools?\\b.{0,20}\\b(trending|top|hot)\\b|pool liquidity",
  "not_path": [
   "swimming",
   "exit"
  ]
 },
 "market brief": {
  "ask": [
   "market_briefing",
   "market_summary",
   "market_snapshot",
   "market_overview",
   "market_recap"
  ],
  "path": [
   "market_brief",
   "market_briefing",
   "market_summary",
   "market_snapshot",
   "market_overview",
   "market_recap"
  ],
  "describes": "\\bmarkets?\\b\\W{0,20}(?:\\b20\\d{2}\\b\\W{0,20})?\\b(briefs?|briefings?|summary|summaries|snapshots?|overviews?|recaps?)\\b|\\b(briefs?|briefings?|summary|summaries|snapshots?|overviews?|recaps?)\\b.{0,30}\\bmarkets?\\b",
  "not_path": [
   "prediction",
   "job",
   "jobs"
  ]
 },
 "markdown": {
  "ask": [
   "markdown"
  ],
  "path": [
   "markdown"
  ],
  "describes": "markdown",
  "not_path": []
 },
 "news": {
  "ask": [
   "news",
   "headline",
   "headlines"
  ],
  "path": [
   "news",
   "headlines"
  ],
  "describes": "news|headline",
  "not_path": [
   "markets",
   "feeds",
   "sentiment"
  ],
  "broad": {
   "path": ["articles"],
   "says": /\b(?:news|headlines?)\b/i,
   "unless": /\bnot (?:a )?news\b/i
  }
 },
 "nft": {
  "ask": [
   "nft",
   "nfts"
  ],
  "path": [
   "nft",
   "nfts"
  ],
  "describes": "nft",
  "not_path": []
 },
 "pdf": {
  "ask": [
   "pdf"
  ],
  "path": [
   "pdf"
  ],
  "describes": "pdf",
  "not_path": [
   "unlock",
   "render"
  ]
 },
 "phone number": {
  "ask": [
   "phone",
   "phone_number",
   "phone_numbers"
  ],
  "path": [
   "phone",
   "phone_number"
  ],
  "describes": "phone number",
  "not_path": []
 },
 "prediction market": {
  "ask": [
   "prediction_market",
   "prediction_markets",
   "polymarket",
   "kalshi"
  ],
  "path": [
   "polymarket",
   "kalshi",
   "prediction_market",
   "prediction_markets"
  ],
  "describes": "polymarket|kalshi|prediction market",
  "not_path": []
 },
 "qr code": {
  "ask": [
   "qr",
   "qr_code"
  ],
  "path": [
   "qr",
   "qrcode"
  ],
  "describes": "qr",
  "not_path": []
 },
 "real estate": {
  "ask": [
   "real_estate",
   "property_data",
   "property_value",
   "rent_estimate",
   "home_value"
  ],
  "path": [
   "realestate",
   "real_estate",
   "property"
  ],
  "describes": "propert(y|ies)|rental|rent",
  "not_path": []
 },
 "reddit": {
  "ask": [
   "reddit"
  ],
  "path": [
   "reddit"
  ],
  "describes": "reddit|subreddit",
  "not_path": []
 },
 "sanctions": {
  "ask": [
   "sanctions",
   "sanction",
   "ofac"
  ],
  "path": [
   "sanctions",
   "ofac"
  ],
  "describes": "sanction|ofac",
  "not_path": [
   "tx",
   "latest"
  ]
 },
 "screenshot": {
  "ask": [
   "screenshot",
   "screenshots"
  ],
  "path": [
   "screenshot",
   "screenshots"
  ],
  "describes": "screenshot",
  "not_path": []
 },
 "smart money": {
  "ask": [
   "smart_money",
   "smart_money_flow",
   "smart_money_flows",
   "money_flow",
   "money_flows",
   "whale",
   "whale_flow",
   "whale_feed"
  ],
  "path": [
   "whale_flow",
   "whale-flow",
   "whale_alert",
   "whale-alert",
   "money_flow",
   "smart_money"
  ],
  "describes": "smart money|money flow|whale",
  "not_path": [
   "smart_contract",
   "contract"
  ]
 },
 "sec filing": {
  "ask": [
   "sec_filing",
   "sec_filings",
   "edgar",
   "filings",
   "10_k"
  ],
  "path": [
   "sec_filings",
   "filings",
   "edgar",
   "sec"
  ],
  "describes": "sec filing|edgar|10-k|form d\\b|13f",
  "not_path": [
   "private",
   "ticker",
   "report"
  ]
 },
 "sentiment": {
  "ask": [
   "sentiment"
  ],
  "path": [
   "sentiment"
  ],
  "describes": "sentiment",
  "not_path": []
 },
 "speech": {
  "ask": [
   "text_to_speech",
   "tts",
   "speech"
  ],
  "path": [
   "text_to_speech",
   "tts",
   "speech",
   "audio_speech"
  ],
  "describes": "speech|spoken|narration",
  "not_path": []
 },
 "stock price": {
  "ask": [
   "stock_price",
   "stock_quote",
   "share_price",
   "stock_prices",
   "stock_quotes"
  ],
  "path": [
   "stock_quote",
   "stock_price",
   "stocks_quote",
   "stock",
   "quote_stock"
  ],
  "describes": "stock price|stock quote|share price|quote for",
  "not_path": []
 },
 "summarize": {
  "ask": [
   "summarize",
   "summarise",
   "summarization",
   "summary"
  ],
  "path": [
   "summarize",
   "summarise",
   "text_summarize",
   "summary"
  ],
  "describes": "summar(y|ize) of a (page|document|topic)|summariz|page or pdf summary",
  "not_path": [
   "news"
  ]
 },
 "time zone": {
  "ask": [
   "timezone",
   "time_zone",
   "timezones",
   "time_zones"
  ],
  "path": [
   "timezone",
   "time_zone",
   "timezones"
  ],
  "describes": "time zone|timezone",
  "not_path": []
 },
 "token risk": {
  "ask": [
   "token_risk",
   "token_safety",
   "honeypot",
   "rug_pull",
   "rug_check",
   "rug",
   "token_scan",
   "token_check",
   "token_security"
  ],
  "path": [
   "honeypot",
   "token_risk",
   "token_safety",
   "rug",
   "rug_check",
   "rugcheck",
   "token_check",
   "token_scan"
  ],
  "describes": "honeypot|rug\\b|rug.?pull|token risk|token safety|token structural risk",
  "not_path": [],
  "broad": {
   "path": ["scan", "quick"],
   "says": /\btoken(?:'s)? (?:safety|risk|security|check|report)|\b(?:rug|honeypot)[^.]{0,40}\btokens?\b|\btokens?\b[^.]{0,60}\b(?:rug|honeypot)/i,
   "unless": /\bnot token safety\b/i
  }
 },
 "transcription": {
  "ask": [
   "transcription",
   "transcriptions",
   "transcribe",
   "transcribing",
   "audio_transcription",
   "transcribe_audio",
   "audio_to_text",
   "video_to_text",
   "whisper",
   "mp3_to_text",
   "file_to_text",
   "voice_to_text",
   "recording_to_text",
   "audio_file"
  ],
  "path": [
   "transcript",
   "transcripts",
   "transcription",
   "transcriptions",
   "transcribe"
  ],
  "describes": "transcri(pt|be|ption)|speech.?to.?text",
  "not_path": [
   "earnings",
   "summary"
  ]
 },
 "tweet": {
  "ask": [
   "twitter",
   "tweet",
   "tweets"
  ],
  "path": [
   "twitter",
   "tweets",
   "tweet"
  ],
  "describes": "tweet|twitter",
  "not_path": [
   "retweeted_by"
  ]
 },
 "vat": {
  "ask": [
   "vat",
   "vat_number",
   "vat_check"
  ],
  "path": [
   "vat"
  ],
  "describes": "vat",
  "not_path": [
   "logistics",
   "mod97"
  ]
 },
 "wallet": {
  "ask": [
   "wallet",
   "wallet_balance",
   "wallets"
  ],
  "path": [
   "wallet",
   "wallets"
  ],
  "describes": "balance|holding|portfolio",
  "not_path": [
   "ping",
   "safety"
  ]
 },
 "yield": {
  "ask": [
   "yield",
   "yields",
   "apy"
  ],
  "path": [
   "yield",
   "yields",
   "apy"
  ],
  "describes": "apy|lending yield|defi yield",
  "not_path": []
 },
 "youtube": {
  "ask": [
   "youtube"
  ],
  "path": [
   "youtube"
  ],
  "describes": "youtube",
  "not_path": []
 }
} as const satisfies Record<string, UseTopic>;

/** 0 件のときに返す一覧。1つだけ書いても通じる名前だけ（article と text は動作と一緒の時しか読まない）。 */
export const KNOWN_JOBS: readonly string[] = [
  "bitcoin price",
  "bonding curve",
  "chat model",
  "company",
  "company financials",
  "convert",
  "crypto price",
  "cve",
  "dns",
  "domain",
  "draw",
  "email check",
  "ethereum price",
  "exchange rate",
  "flight status",
  "funding rate",
  "gas price",
  "generate",
  "geocode",
  "holiday",
  "iban",
  "image",
  "image generation",
  "instagram",
  "ip address",
  "jobs",
  "liquidity pool",
  "market brief",
  "markdown",
  "news",
  "nft",
  "pdf",
  "phone number",
  "prediction market",
  "qr code",
  "real estate",
  "reddit",
  "sanctions",
  "scrape",
  "screenshot",
  "search",
  "sec filing",
  "smart money",
  "sentiment",
  "speech",
  "stock price",
  "summarize",
  "time zone",
  "token price",
  "token risk",
  "transcription",
  "translate",
  "tweet",
  "vat",
  "wallet",
  "weather",
  "yield",
  "youtube",
];

/** 用途の path の語のうち一番長い1語。like だけで読む相手（試験の偽物など）に渡す。 */
export function likeTokenOfUse(useKey: string): string | null {
  const words = USE_TOPICS[useKey]?.path[0]?.split("_") ?? [];
  return words.length === 0 ? null : words.reduce((best, word) => (word.length > best.length ? word : best));
}

/**
 * 用途の path の語が、resource_key（host と path）の道に単語として並ぶ行だけを読む式（Postgres の ~*）。
 * fit.ts の hasPhrase と同じ切り方。1語の部分一致（ip が ship に当たる）で候補の枠を使い切らない。
 */
export function pathRegexOfUse(useKey: string): string | null {
  const phrases = [...(USE_TOPICS[useKey]?.path ?? []), ...(USE_TOPICS[useKey]?.broad?.path ?? [])];
  if (phrases.length === 0) return null;
  return `/(.*[^a-z0-9])?(${phrases.map((p) => p.split("_").join("[^a-z0-9]+")).join("|")})([^a-z0-9]|$)`;
}

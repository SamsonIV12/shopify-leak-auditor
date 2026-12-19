import * as cheerio from "cheerio";

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
};

function normalizeStoreUrl(rawUrl) {
  let cleaned = (rawUrl || "").trim();
  if (!cleaned) throw new Error("Please enter a store URL.");
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = "https://" + cleaned;
  }
  const parsed = new URL(cleaned);
  return `${parsed.protocol}//${parsed.host}`;
}

async function safeFetch(url, type = "text", timeoutMs = 3500) {
  const res = await fetch(url, {
    headers: FETCH_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const data = type === "json" ? await res.json() : await res.text();
  return { data, finalUrl: res.url };
}

function stripHtml(html) {
  if (!html) return "";
  const $ = cheerio.load(html);
  return $.text().replace(/\s+/g, " ").trim();
}

function countWords(text) {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function detectSupportStack(html) {
  const lower = (html || "").toLowerCase();
  const helpdesks = [];
  if (lower.includes("gorgias")) helpdesks.push("Gorgias");
  if (lower.includes("zendesk") || lower.includes("zdassets")) helpdesks.push("Zendesk");
  if (lower.includes("richpanel")) helpdesks.push("Richpanel");
  if (lower.includes("tidio")) helpdesks.push("Tidio");
  if (lower.includes("intercom")) helpdesks.push("Intercom");
  if (lower.includes("reamaze")) helpdesks.push("Re:amaze");
  if (lower.includes("freshdesk")) helpdesks.push("Freshdesk");
  if (lower.includes("helpscout") || lower.includes("beacon-v2")) helpdesks.push("Help Scout");
  if (lower.includes("hs-scripts") || lower.includes("hubspot")) helpdesks.push("HubSpot Chat");
  if (lower.includes("livechatinc")) helpdesks.push("LiveChat");
  if (lower.includes("gladly")) helpdesks.push("Gladly");
  if (lower.includes("kustomer")) helpdesks.push("Kustomer");
  if (lower.includes("crisp.chat")) helpdesks.push("Crisp");
  if (lower.includes("tawk.to")) helpdesks.push("Tawk.to");
  if (
    lower.includes("shopify-inbox") ||
    lower.includes("shopifychat") ||
    lower.includes("inbox.shopify")
  ) {
    helpdesks.push("Shopify Inbox");
  }

  const selfServeTools = [];
  if (lower.includes("loopreturns")) selfServeTools.push("Loop Returns");
  if (lower.includes("aftership")) selfServeTools.push("AfterShip");
  if (lower.includes("parcelpanel")) selfServeTools.push("ParcelPanel");
  if (lower.includes("happyreturns")) selfServeTools.push("Happy Returns");
  if (lower.includes("returngo")) selfServeTools.push("ReturnGO");
  if (lower.includes("getredo")) selfServeTools.push("Redo");
  if (lower.includes("malomo")) selfServeTools.push("Malomo");
  if (lower.includes("wonderment")) selfServeTools.push("Wonderment");
  if (lower.includes("tracktor")) selfServeTools.push("Tracktor");
  if (lower.includes("17track")) selfServeTools.push("17Track");
  if (
    lower.includes("track-order") ||
    lower.includes("track-your-order") ||
    lower.includes("order-tracking") ||
    lower.includes("order-lookup") ||
    lower.includes("/apps/track") ||
    lower.includes("/pages/track") ||
    lower.includes("/a/returns")
  ) {
    selfServeTools.push("Order Tracking / Returns Link");
  }

  const emailMatches = html.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  const filteredEmails = [...new Set(emailMatches)].filter(
    (e) =>
      !e.endsWith(".png") &&
      !e.endsWith(".jpg") &&
      !e.includes("example.com") &&
      !e.includes("sentry")
  );

  return {
    helpdesks,
    selfServeTools,
    supportEmails: filteredEmails.slice(0, 5),
    usesRawEmailOnly: helpdesks.length === 0,
  };
}

function analyzeRobotsTxt(robotsText) {
  if (!robotsText) return { found: false, blockedBots: [] };
  const botsToCheck = [
    { name: "OAI-SearchBot", role: "ChatGPT Search" },
    { name: "ChatGPT-User", role: "ChatGPT Live Browsing" },
    { name: "PerplexityBot", role: "Perplexity Search" },
    { name: "GPTBot", role: "OpenAI Training" },
    { name: "ClaudeBot", role: "Anthropic" },
  ];

  const lines = robotsText.split("\n").map((l) => l.trim());
  const blockedBots = [];
  let currentAgent = "";

  for (const line of lines) {
    if (line.toLowerCase().startsWith("user-agent:")) {
      currentAgent = line.split(":")[1]?.trim() || "";
    } else if (line.toLowerCase() === "disallow: /") {
      for (const bot of botsToCheck) {
        if (currentAgent.toLowerCase() === bot.name.toLowerCase()) {
          blockedBots.push(bot);
        }
      }
    }
  }

  return { found: true, blockedBots };
}

function analyzePolicy(html, name) {
  if (!html) {
    return { name, exists: false, wordCount: 0, hasClearTimeline: false, excerpt: "" };
  }
  const $ = cheerio.load(html);
  const mainText =
    $(".shopify-policy__body").text() || $("main").text() || $("body").text();
  const cleanText = mainText.replace(/\s+/g, " ").trim();
  const wordCount = countWords(cleanText);

  const hasClearTimeline =
    /\b(\d+\s*[-–to]*\s*\d*\s*(business\s*)?(days?|hours?|weeks?))\b/i.test(cleanText);

  return {
    name,
    exists: wordCount > 25,
    wordCount,
    hasClearTimeline,
    excerpt: cleanText.slice(0, 800),
  };
}

function extractProductSchema(html) {
  if (!html) return { hasProductSchema: false, fields: {} };
  const $ = cheerio.load(html);
  let productNode = null;

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const raw = $(el).html();
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed)
        ? parsed
        : parsed["@graph"]
        ? parsed["@graph"]
        : [parsed];

      for (const item of items) {
        const type = item?.["@type"];
        if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) {
          productNode = item;
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  if (!productNode) return { hasProductSchema: false, fields: {} };

  const offers = Array.isArray(productNode.offers)
    ? productNode.offers[0]
    : productNode.offers;

  return {
    hasProductSchema: true,
    fields: {
      hasPrice: Boolean(offers?.price || offers?.lowPrice),
      hasAvailability: Boolean(offers?.availability),
      hasBrand: Boolean(productNode.brand),
      hasSkuOrGtin: Boolean(productNode.sku || productNode.gtin || productNode.mpn),
      hasReviews: Boolean(productNode.aggregateRating),
      hasReturnOrShippingSchema: Boolean(
        offers?.hasMerchantReturnPolicy || offers?.shippingDetails
      ),
    },
  };
}

export async function scanShopifyStore(rawUrl) {
  const baseUrl = normalizeStoreUrl(rawUrl);

  const [homeRes, productsRes, robotsRes, shippingRes, refundRes] =
    await Promise.allSettled([
      safeFetch(baseUrl, "text"),
      safeFetch(`${baseUrl}/products.json?limit=250`, "json"),
      safeFetch(`${baseUrl}/robots.txt`, "text"),
      safeFetch(`${baseUrl}/policies/shipping-policy`, "text"),
      safeFetch(`${baseUrl}/policies/refund-policy`, "text"),
    ]);

  const homeHtml = homeRes.status === "fulfilled" ? homeRes.value.data : "";
  const finalBaseUrl =
    homeRes.status === "fulfilled" ? new URL(homeRes.value.finalUrl).origin : baseUrl;

  const productsData =
    productsRes.status === "fulfilled" ? productsRes.value.data?.products || [] : [];

  const isShopify =
    homeHtml.includes("cdn.shopify.com") ||
    homeHtml.includes("Shopify.theme") ||
    productsData.length > 0;

  if (!isShopify && homeRes.status === "rejected") {
    throw new Error("Could not reach this website. Please check the URL and try again.");
  }

  let totalImages = 0;
  let missingAltImages = 0;
  let totalWords = 0;
  let thinDescriptions = 0;
  let missingSizingOrSpecs = 0;
  let missingMaterialsOrCare = 0;
  let missingShippingMentions = 0;
  const flaggedProducts = [];
  const sampleProducts = [];

  for (const p of productsData) {
    const lowerTitle = (p.title || "").toLowerCase();
    const lowerType = (p.product_type || "").toLowerCase();
    if (
      /\b(shipping|gift card|protection|insurance|tip|fee|charge|donation|route)\b/i.test(
        `${lowerTitle} ${lowerType}`
      )
    ) {
      continue;
    }

    const price = p.variants?.[0]?.price || "";
    const text = stripHtml(p.body_html);
    const words = countWords(text);
    totalWords += words;

    if (sampleProducts.length < 5) {
      sampleProducts.push({
        title: p.title,
        price,
        url: `${finalBaseUrl}/products/${p.handle}`,
        description: text.slice(0, 300),
      });
    }

    const lower = text.toLowerCase();
    const hasSpecs =
      /\b(size|sizing|fit|inch|inches|cm|mm|oz|ml|dimension|length|width|height|weight|chart)\b/i.test(
        lower
      );
    const hasMaterials =
      /\b(material|cotton|polyester|leather|steel|wood|fabric|wash|care|clean|ingredient|made of|100%)\b/i.test(
        lower
      );
    const hasShippingOrWarranty =
      /\b(ship|shipping|delivery|days|warranty|guarantee|return)\b/i.test(lower);

    const imgs = p.images || [];
    let prodMissingAlt = 0;
    for (const img of imgs) {
      totalImages++;
      if (!img.alt || img.alt.trim().length < 3) {
        missingAltImages++;
        prodMissingAlt++;
      }
    }

    const issues = [];
    if (words < 50) {
      thinDescriptions++;
      issues.push(`Thin description (${words} words)`);
    }
    if (!hasSpecs) {
      missingSizingOrSpecs++;
      issues.push("Missing sizing/dimensions");
    }
    if (!hasMaterials) {
      missingMaterialsOrCare++;
      issues.push("Missing materials/care info");
    }
    if (!hasShippingOrWarranty) {
      missingShippingMentions++;
    }
    if (prodMissingAlt > 0) {
      issues.push(`${prodMissingAlt} image(s) missing alt text`);
    }

    if (issues.length > 0) {
      flaggedProducts.push({
        id: p.id,
        title: p.title,
        price,
        handle: p.handle,
        url: `${finalBaseUrl}/products/${p.handle}`,
        wordCount: words,
        missingAltCount: prodMissingAlt,
        descriptionText: text,
        issueCount: issues.length,
        issues,
      });
    }
  }

  flaggedProducts.sort((a, b) => b.issueCount - a.issueCount || a.wordCount - b.wordCount);

  const sampleHandles = productsData.slice(0, 3).map((p) => p.handle);
  const productPageResults = await Promise.allSettled(
    sampleHandles.map((handle) => safeFetch(`${finalBaseUrl}/products/${handle}`, "text"))
  );

  const schemaChecks = productPageResults
    .filter((r) => r.status === "fulfilled")
    .map((r) => extractProductSchema(r.value.data));

  // Verify weakest product's live HTML page in case theme sections/metafields are used
  if (flaggedProducts.length > 0) {
    try {
      const topWeak = flaggedProducts[0];
      const livePage = await safeFetch(topWeak.url, "text", 3500);
      const $live = cheerio.load(livePage.data);
      const jsonLdDesc =
        $live('meta[name="description"]').attr("content") || "";
      const mainText = $live("main").text().replace(/\s+/g, " ").trim();
      const liveWords = countWords(jsonLdDesc || mainText);

      if (topWeak.wordCount < 20 && liveWords > topWeak.wordCount) {
        topWeak.descriptionText = (jsonLdDesc + "\n" + mainText.slice(0, 1200)).trim();
        topWeak.wordCount = countWords(jsonLdDesc) || topWeak.wordCount;
        topWeak.issues = topWeak.issues.filter(
          (i) => !i.startsWith("Thin description")
        );
        if (topWeak.issues.length === 0) {
          topWeak.issues.push("Theme-block description (check materials/care & alt text)");
        }
      }
    } catch {
      // Keep original /products.json data if live fetch fails
    }
  }

  const productCount = productsData.length;

  return {
    storeUrl: finalBaseUrl,
    isShopify,
    scannedAt: new Date().toISOString(),
    supportStack: detectSupportStack(homeHtml),
    robots: analyzeRobotsTxt(robotsRes.status === "fulfilled" ? robotsRes.value.data : ""),
    policies: {
      shipping: analyzePolicy(
        shippingRes.status === "fulfilled" ? shippingRes.value.data : "",
        "Shipping Policy"
      ),
      refund: analyzePolicy(
        refundRes.status === "fulfilled" ? refundRes.value.data : "",
        "Refund Policy"
      ),
    },
    catalog: {
      productCount,
      avgWordCount: productCount > 0 ? Math.round(totalWords / productCount) : 0,
      thinDescriptions,
      missingSizingOrSpecs,
      missingMaterialsOrCare,
      missingShippingMentions,
      totalImages,
      missingAltImages,
      flaggedProducts,
      sampleProducts,
    },
    schemaSample: schemaChecks,
  };
}
export function scoreStoreAudit(scan) {
  const { catalog, policies, supportStack, robots, schemaSample } = scan;
  const count = catalog.productCount || 1; // avoid division by zero

  // 1. Product Clarity & Conversion Score (0-100)
  let productScore = 100;
  const thinPct = catalog.thinDescriptions / count;
  const noSpecsPct = catalog.missingSizingOrSpecs / count;
  const noMaterialPct = catalog.missingMaterialsOrCare / count;
  const missingAltPct =
    catalog.totalImages > 0 ? catalog.missingAltImages / catalog.totalImages : 0;

  if (catalog.productCount === 0) {
    productScore = 40;
  } else {
    productScore -= Math.round(thinPct * 35);
    productScore -= Math.round(noSpecsPct * 25);
    productScore -= Math.round(noMaterialPct * 20);
    productScore -= Math.round(missingAltPct * 20);
  }
  productScore = Math.max(0, Math.min(100, productScore));

  // 2. Policy & WISMO Prevention Score (0-100)
  let policyScore = 100;
  if (!policies.shipping.exists) policyScore -= 35;
  else if (!policies.shipping.hasClearTimeline) policyScore -= 15;

  if (!policies.refund.exists) policyScore -= 35;
  else if (!policies.refund.hasClearTimeline) policyScore -= 15;

  const noShippingOnProdPct = catalog.missingShippingMentions / count;
  policyScore -= Math.round(noShippingOnProdPct * 20);
  policyScore = Math.max(0, Math.min(100, policyScore));

  // 3. Support Deflection & Self-Serve Score (0-100)
  let supportScore = 100;
  if (supportStack.usesRawEmailOnly) supportScore -= 40;
  if (supportStack.selfServeTools.length === 0) supportScore -= 35;
  if (supportStack.supportEmails.some((e) => e.endsWith("@gmail.com"))) {
    supportScore -= 15;
  }
  supportScore = Math.max(0, Math.min(100, supportScore));

  // 4. Technical & AI Discoverability Score (0-100)
  let techScore = 100;
  const hasAnySchema = schemaSample.some((s) => s.hasProductSchema);
  if (!hasAnySchema) {
    techScore -= 45;
  } else {
    const firstSchema = schemaSample.find((s) => s.hasProductSchema)?.fields || {};
    if (!firstSchema.hasPrice) techScore -= 15;
    if (!firstSchema.hasAvailability) techScore -= 10;
    if (!firstSchema.hasSkuOrGtin) techScore -= 10;
    if (!firstSchema.hasReturnOrShippingSchema) techScore -= 10;
  }

  const searchBotsBlocked = robots.blockedBots.filter((b) =>
    ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot"].includes(b.name)
  );
  if (searchBotsBlocked.length > 0) techScore -= 25;
  techScore = Math.max(0, Math.min(100, techScore));

  // Weighted Overall Score
  const overallScore = Math.round(
    productScore * 0.35 +
      policyScore * 0.30 +
      supportScore * 0.20 +
      techScore * 0.15
  );

  // Build Concrete, Actionable Leak Cards
  const leaks = [];

  if (catalog.productCount > 0 && catalog.thinDescriptions > 0) {
    leaks.push({
      severity: thinPct > 0.4 ? "critical" : "warning",
      category: "Conversion & Pre-Sale Questions",
      title: `${catalog.thinDescriptions} of ${catalog.productCount} products have thin descriptions (< 50 words)`,
      impact:
        "Shoppers clicking paid ads bounce when key questions aren't answered, or email support before buying.",
      fix: "Expand product copy with structured bullet points covering benefits, sizing, and exact use cases.",
    });
  }

  if (catalog.productCount > 0 && catalog.missingSizingOrSpecs > 0) {
    leaks.push({
      severity: noSpecsPct > 0.5 ? "critical" : "warning",
      category: "Returns & Sizing Tickets",
      title: `${catalog.missingSizingOrSpecs} products are missing sizing, dimensions, or fit details`,
      impact:
        "Unclear sizing is the #1 driver of 'Will this fit?' emails and costly size-exchange returns.",
      fix: "Add exact dimensions (cm/inches), model height/fit notes, or a quick sizing guide to every product.",
    });
  }

  if (!policies.shipping.exists || !policies.shipping.hasClearTimeline) {
    leaks.push({
      severity: !policies.shipping.exists ? "critical" : "warning",
      category: "WISMO ('Where Is My Order?') Overload",
      title: !policies.shipping.exists
        ? "No standard Shipping Policy page found"
        : "Shipping Policy lacks clear processing + delivery day estimates",
      impact:
        "When customers don't know exact dispatch and transit days, they email 'Where is my order?' within 48 hours of buying.",
      fix: "State exact processing time (e.g., 1-2 business days) and delivery windows on both your Shipping Policy and product pages.",
    });
  }

  if (!policies.refund.exists || !policies.refund.hasClearTimeline) {
    leaks.push({
      severity: !policies.refund.exists ? "critical" : "warning",
      category: "Checkout Hesitation",
      title: !policies.refund.exists
        ? "No standard Refund/Return Policy page found"
        : "Refund Policy doesn't clearly state a return window (e.g., 30 days)",
      impact:
        "First-time buyers hesitate to enter their card if they can't quickly confirm how easy returns are.",
      fix: "Highlight a clear return window (e.g., 30-day returns) and exact steps to request a return.",
    });
  }

  if (supportStack.usesRawEmailOnly || supportStack.selfServeTools.length === 0) {
    leaks.push({
      severity: "warning",
      category: "Daily Inbox Overload",
      title: supportStack.usesRawEmailOnly
        ? "No dedicated helpdesk widget detected — support appears to be handled manually via email"
        : "No self-serve order tracking or return portal detected",
      impact:
        "Your team is likely manually looking up order statuses and replying to repetitive WISMO & return emails every day.",
      fix: "Add a self-serve tracking link or automate Gmail/inbox draft replies directly from Shopify order data.",
    });
  }

  if (catalog.missingAltImages > 0) {
    leaks.push({
      severity: missingAltPct > 0.5 ? "warning" : "info",
      category: "Accessibility & AI Search",
      title: `${catalog.missingAltImages} of ${catalog.totalImages} product images are missing alt text`,
      impact:
        "Google Shopping, screen readers, and AI shopping crawlers rely on alt text to understand what your product photos show.",
      fix: "Bulk-generate descriptive alt text (product name + color + angle/material) for all product images.",
    });
  }

  if (searchBotsBlocked.length > 0) {
    leaks.push({
      severity: "critical",
      category: "AI Shopping Visibility",
      title: `robots.txt is blocking AI search crawlers: ${searchBotsBlocked
        .map((b) => b.name)
        .join(", ")}`,
      impact:
        "ChatGPT Search and Perplexity cannot index your live products or recommend your store to shoppers.",
      fix: "Update robots.txt.liquid to allow OAI-SearchBot and PerplexityBot while keeping training bots blocked if preferred.",
    });
  }

  if (!hasAnySchema) {
    leaks.push({
      severity: "warning",
      category: "Structured Data",
      title: "No valid Product JSON-LD schema detected on sampled product pages",
      impact:
        "Search engines and shopping assistants struggle to reliably read your live price, stock status, and reviews.",
      fix: "Ensure your Shopify theme outputs standard Product schema.org JSON-LD markup.",
    });
  }

  return {
    overallScore,
    subScores: {
      productClarity: productScore,
      policyClarity: policyScore,
      supportDeflection: supportScore,
      technicalDiscoverability: techScore,
    },
    leaks,
  };
}
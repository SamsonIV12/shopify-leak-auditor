import { NextResponse } from "next/server";
import { scanShopifyStore } from "../../../lib/shopifyScanner";
import { scoreStoreAudit } from "../../../lib/scorer";
import { generateAiAuditInsights } from "../../../lib/aiAnalyzer";

export const maxDuration = 60;

export async function POST(req) {
  try {
    const body = await req.json();
    const url = body?.url;

    if (!url || typeof url !== "string") {
      return NextResponse.json(
        { error: "Please provide a valid Shopify store URL." },
        { status: 400 }
      );
    }

    // 1. Scan public store endpoints
    const scan = await scanShopifyStore(url);

    // 2. Score leaks & conversion/support gaps
    const scored = scoreStoreAudit(scan);

    // 3. Run Gemini buyer-objection & product rewrite
    const aiInsights = await generateAiAuditInsights(scan, scored);

    // Strip heavy raw descriptionText before sending to frontend
    const lightweightFlagged = scan.catalog.flaggedProducts.map(
      ({ descriptionText, ...rest }) => rest
    );

    return NextResponse.json({
      storeUrl: scan.storeUrl,
      isShopify: scan.isShopify,
      scannedAt: scan.scannedAt,
      supportStack: scan.supportStack,
      robots: scan.robots,
      policies: {
        shipping: {
          exists: scan.policies.shipping.exists,
          wordCount: scan.policies.shipping.wordCount,
          hasClearTimeline: scan.policies.shipping.hasClearTimeline,
        },
        refund: {
          exists: scan.policies.refund.exists,
          wordCount: scan.policies.refund.wordCount,
          hasClearTimeline: scan.policies.refund.hasClearTimeline,
        },
      },
      catalogSummary: {
        productCount: scan.catalog.productCount,
        avgWordCount: scan.catalog.avgWordCount,
        thinDescriptions: scan.catalog.thinDescriptions,
        missingSizingOrSpecs: scan.catalog.missingSizingOrSpecs,
        missingMaterialsOrCare: scan.catalog.missingMaterialsOrCare,
        totalImages: scan.catalog.totalImages,
        missingAltImages: scan.catalog.missingAltImages,
      },
      flaggedProducts: lightweightFlagged,
      schemaSample: scan.schemaSample,
      ...scored,
      aiInsights,
    });
  } catch (err) {
    console.error("Audit error:", err);
    return NextResponse.json(
      {
        error:
          err?.message ||
          "Could not scan this store. Make sure the URL is correct and publicly accessible.",
      },
      { status: 500 }
    );
  }
}
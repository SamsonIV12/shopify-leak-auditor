import { GoogleGenAI } from "@google/genai";

const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
];

export async function generateAiAuditInsights(scan, scoredAudit) {
  const weakestProduct = scan.catalog.flaggedProducts[0] || null;

  if (!process.env.GEMINI_API_KEY) {
    return {
      available: false,
      reason: "GEMINI_API_KEY is not configured in .env.local.",
    };
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const prompt = `
You are a senior Shopify CRO (Conversion Rate Optimization) and Customer Support Automation consultant.
Analyze this real Shopify store scan and return ONLY valid JSON (no markdown, no code fences).

STORE DATA:
- Store URL: ${scan.storeUrl}
- Overall Leak Score: ${scoredAudit.overallScore}/100
- Total Products Scanned: ${scan.catalog.productCount}
- Average Description Word Count: ${scan.catalog.avgWordCount}
- Thin Descriptions (<50 words): ${scan.catalog.thinDescriptions}
- Missing Sizing/Dimensions: ${scan.catalog.missingSizingOrSpecs}
- Missing Materials/Care: ${scan.catalog.missingMaterialsOrCare}
- Support Stack Detected: ${
    scan.supportStack.helpdesks.length > 0
      ? scan.supportStack.helpdesks.join(", ")
      : "None (likely manual email)"
  }
- Self-Serve Tracking/Returns: ${
    scan.supportStack.selfServeTools.length > 0
      ? scan.supportStack.selfServeTools.join(", ")
      : "None detected"
  }
- Shipping Policy Exists: ${scan.policies.shipping.exists} (Clear timeline: ${
    scan.policies.shipping.hasClearTimeline
  })
- Refund Policy Exists: ${scan.policies.refund.exists} (Clear timeline: ${
    scan.policies.refund.hasClearTimeline
  })

WEAKEST PRODUCT TO REWRITE:
${
  weakestProduct
    ? `Title: ${weakestProduct.title}
URL: ${weakestProduct.url}
Current Description: "${weakestProduct.descriptionText.slice(0, 800) || "(Empty)"}"
Detected Issues: ${weakestProduct.issues.join(", ")}`
    : "No product catalog found via /products.json."
}

Return a JSON object with this exact shape:
{
  "executiveSummary": "2-3 direct, practical sentences explaining the biggest revenue and daily support-ticket leaks on this specific store.",
  "predictedDailyTickets": [
    "Specific repetitive email #1 this store likely receives daily and why",
    "Specific repetitive email #2 this store likely receives daily and why",
    "Specific repetitive email #3 this store likely receives daily and why"
  ],
  "productRewrite": {
    "productTitle": "Exact title of the weakest product (or 'N/A')",
    "productUrl": "Exact URL (or '')",
    "buyerObjections": [
      "Specific question or hesitation a paid-ad visitor would have on this product",
      "Second specific hesitation",
      "Third specific hesitation"
    ],
    "rewrittenDescription": "A ready-to-paste, high-converting product description with a short hook, bulleted Key Specs/Materials/Sizing, and a shipping/returns reassurance line. Do NOT use [Insert X] brackets inside the description; write clean, natural copy and add a short 'Note for Store Owner: Confirm exact [specs]' line at the very end if measurements are missing.",
    "suggestedAltText": "Concise, descriptive image alt text for this product"
  }
}
`;

  for (const modelName of FALLBACK_MODELS) {
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
          },
        }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("AI timeout")), 7000)
        ),
      ]);

      const rawText = (response.text || "")
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();

      const parsed = JSON.parse(rawText);

      return {
        available: true,
        modelUsed: modelName,
        ...parsed,
      };
    } catch (err) {
      console.warn(
        `Model ${modelName} failed (${err?.message || "error"}), trying fallback...`
      );
    }
  }

  return {
    available: false,
    reason: "All AI models are currently busy—technical audit completed normally.",
  };
}
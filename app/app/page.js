"use client";

import { useState } from "react";

function scoreColor(score) {
  if (score >= 75) return "text-emerald-600 bg-emerald-50 border-emerald-200";
  if (score >= 50) return "text-amber-600 bg-amber-50 border-amber-200";
  return "text-rose-600 bg-rose-50 border-rose-200";
}

function severityBadge(severity) {
  if (severity === "critical")
    return "bg-rose-100 text-rose-800 border-rose-200";
  if (severity === "warning")
    return "bg-amber-100 text-amber-800 border-amber-200";
  return "bg-sky-100 text-sky-800 border-sky-200";
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);
  const [customProductUrl, setCustomProductUrl] = useState("");
  const [rewritingProduct, setRewritingProduct] = useState(false);
  const [rewriteError, setRewriteError] = useState("");
  const [pendingQuestions, setPendingQuestions] = useState(null);
  const [userAnswers, setUserAnswers] = useState({});

  async function runAudit(targetUrl) {
    const storeToScan = (targetUrl ?? url).trim();
    if (!storeToScan) return;

    setUrl(storeToScan);
    setLoading(true);
    setError("");
    setResult(null);
    setPendingQuestions(null);
    setRewriteError("");

    try {
      const res = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: storeToScan }),
      });

      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error("This store took too long to respond. Please try again.");
      }

      if (!res.ok) {
        throw new Error(data.error || "Audit failed.");
      }
      setResult(data);
    } catch (err) {
      setError(err.message || "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    runAudit();
  }

  function downloadCsv() {
    if (!result?.flaggedProducts?.length) return;
    const headers = ["Product Title", "URL", "Word Count", "Missing Alt Images", "Issues"];
    const escapeCsv = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

    const rows = result.flaggedProducts.map((p) =>
      [
        escapeCsv(p.title),
        escapeCsv(p.url),
        p.wordCount,
        p.missingAltCount,
        escapeCsv(p.issues.join(" | ")),
      ].join(",")
    );

    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `shopify-leak-audit.csv`;
    link.click();
  }

  function copyRewrite(text) {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function copyCroReport() {
    if (!result?.aiInsights?.croOpportunities?.length) return;
    const clean = (str) => String(str || "").replace(/[—–]/g, ", ");

    const sections = result.aiInsights.croOpportunities.map((op) => {
      const notes = (op.visualBuildNotes || []).map((n) => clean(n)).join("\n");
      return [
        `Opportunity: ${clean(op.opportunityHeadline)}`,
        clean(op.opportunityText),
        "",
        `Why it matters: ${clean(op.whyItMattersHeadline)}`,
        clean(op.whyItMattersText),
        "",
        "Recommended Desktop Copy",
        `• Super headline: ${clean(op.desktopCopy?.superHeadline)}`,
        `• Headline: ${clean(op.desktopCopy?.headline)}`,
        `• Supporting copy: ${clean(op.desktopCopy?.supportingCopy)}`,
        `• Primary CTA: ${clean(op.desktopCopy?.primaryCta)}`,
        `• Secondary CTA: ${clean(op.desktopCopy?.secondaryCta)}`,
        "",
        "Recommended Mobile Copy",
        `• Headline: ${clean(op.mobileCopy?.headline)}`,
        `• Supporting copy: ${clean(op.mobileCopy?.supportingCopy)}`,
        "",
        "Visual Build Notes (3 Callouts)",
        notes,
      ].join("\n");
    });

    const fullText = [
      `CRO AUDIT REPORT: ${result.storeUrl}`,
      "",
      sections.join("\n\n----------------------------------------\n\n"),
      "",
      `Verification Note: ${clean(result.aiInsights.verificationNote)}`,
    ].join("\n");

    navigator.clipboard.writeText(fullText);
    setCopiedReport(true);
    setTimeout(() => setCopiedReport(false), 2000);
  }

  async function inspectProductForQuestions(targetProductUrl) {
    const cleanUrl = (targetProductUrl || customProductUrl).trim();
    if (!cleanUrl) return;

    setCustomProductUrl(cleanUrl);
    setRewritingProduct(true);
    setRewriteError("");
    setPendingQuestions(null);

    document
      .getElementById("product-rewrite-card")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });

    try {
      const res = await fetch("/api/rewrite-product", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productUrl: cleanUrl, action: "inspect" }),
      });
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error("Timed out inspecting this product. Please try again.");
      }
      if (!res.ok) {
        throw new Error(data.error || "Failed to inspect product.");
      }

      const initialAnswers = {};
      for (const q of data.questions || []) {
        initialAnswers[q.key] = q.defaultValue || "";
      }
      setUserAnswers(initialAnswers);
      setPendingQuestions(data);
    } catch (err) {
      setRewriteError(err.message || "Could not inspect product.");
    } finally {
      setRewritingProduct(false);
    }
  }

  async function generateFinalProductCopy(e) {
    e.preventDefault();
    if (!pendingQuestions?.productUrl) return;

    setRewritingProduct(true);
    setRewriteError("");

    try {
      const res = await fetch("/api/rewrite-product", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productUrl: pendingQuestions.productUrl,
          action: "generate",
          userAnswers,
        }),
      });
      const raw = await res.text();
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error("Timed out generating copy. Please try again.");
      }
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate copy.");
      }

      setResult((prev) => ({
        ...prev,
        aiInsights: {
          ...(prev?.aiInsights || {}),
          available: true,
          productRewrite: data.productRewrite,
        },
      }));
      setPendingQuestions(null);
    } catch (err) {
      setRewriteError(err.message || "Could not generate copy.");
    } finally {
      setRewritingProduct(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header / Hero */}
      <div className="bg-slate-900 text-white border-b border-slate-800">
        <div className="max-w-5xl mx-auto px-4 py-12 sm:py-16">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-400/30 text-emerald-300 text-xs font-medium mb-4">
            Free Shopify Conversion &amp; Support-Leak Scanner
          </div>
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight mb-4">
            Find What’s Costing Your Store Sales{" "}
            <span className="text-emerald-400">&amp; Flooding Your Inbox</span>
          </h1>
          <p className="text-slate-300 text-base sm:text-lg max-w-2xl mb-8">
            Paste any Shopify store URL. In seconds, we scan up to 250 products,
            shipping &amp; return policies, support tools, and schema—then rewrite
            your weakest product to eliminate buyer hesitation.
          </p>

          <form
            onSubmit={handleSubmit}
            className="flex flex-col sm:flex-row gap-3 max-w-2xl"
          >
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="e.g. yourbrand.com"
              className="flex-1 px-4 py-3.5 rounded-xl bg-white text-slate-900 placeholder-slate-400 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-400"
              required
            />
            <button
              type="submit"
              disabled={loading}
              className="px-6 py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-600 text-slate-950 font-semibold transition cursor-pointer"
            >
              {loading ? "Scanning Store..." : "Run Free Audit"}
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>Try an example:</span>
            {["allbirds.com", "ridge.com", "brooklinen.com"].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => runAudit(sample)}
                className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer"
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-5xl mx-auto px-4 py-10">
        {loading && (
          <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center shadow-sm">
            <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
            <p className="font-semibold text-lg text-slate-800">
              Auditing storefront, product catalog, policies &amp; JSON-LD...
            </p>
            <p className="text-sm text-slate-500 mt-1">
              This usually takes 5–12 seconds.
            </p>
          </div>
        )}

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-4 mb-6">
            <strong>Scan Error:</strong> {error}
          </div>
        )}

        {result && (
          <div className="space-y-8">
            {!result.isShopify && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-4 text-sm">
                <strong>Note:</strong> This site doesn’t appear to expose standard
                Shopify endpoints (<code>/products.json</code>), so catalog metrics
                may be limited.
              </div>
            )}

            {/* Top Score Overview */}
            <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 pb-6 border-b border-slate-100">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Audit Results For
                  </p>
                  <h2 className="text-2xl font-bold text-slate-900 break-all">
                    {result.storeUrl}
                  </h2>
                  <p className="text-sm text-slate-500 mt-1">
                    {result.catalogSummary.productCount} products scanned •{" "}
                    {result.catalogSummary.avgWordCount} avg words/product •{" "}
                    {result.catalogSummary.totalImages} images checked
                  </p>
                </div>

                <div
                  className={`px-6 py-4 rounded-2xl border text-center shrink-0 ${scoreColor(
                    result.overallScore
                  )}`}
                >
                  <div className="text-4xl font-extrabold">
                    {result.overallScore}
                    <span className="text-lg font-medium opacity-70">/100</span>
                  </div>
                  <div className="text-xs font-semibold uppercase tracking-wide mt-1">
                    Overall Store Health
                  </div>
                </div>
              </div>

              {/* 4 Sub-Scores */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-6">
                {[
                  { label: "Product Clarity", val: result.subScores.productClarity },
                  { label: "Policy & WISMO", val: result.subScores.policyClarity },
                  { label: "Support Deflection", val: result.subScores.supportDeflection },
                  {
                    label: "Technical & AI",
                    val: result.subScores.technicalDiscoverability,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="p-4 rounded-xl bg-slate-50 border border-slate-100"
                  >
                    <div className="text-xs text-slate-500 font-medium">
                      {item.label}
                    </div>
                    <div className="text-2xl font-bold mt-1 text-slate-900">
                      {item.val}
                      <span className="text-sm text-slate-400 font-normal">/100</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Detected Stack Pills */}
              <div className="mt-6 pt-5 border-t border-slate-100 flex flex-wrap gap-2 text-xs">
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-medium">
                  Helpdesk:{" "}
                  {result.supportStack.helpdesks.length > 0
                    ? result.supportStack.helpdesks.join(", ")
                    : "None detected (Manual Email)"}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-medium">
                  Self-Serve:{" "}
                  {result.supportStack.selfServeTools.length > 0
                    ? result.supportStack.selfServeTools.join(", ")
                    : "None detected"}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-medium">
                  Shipping Policy:{" "}
                  {result.policies.shipping.exists
                    ? result.policies.shipping.hasClearTimeline
                      ? "Clear Timeline"
                      : "Missing Timeframe"
                    : "Not Found"}
                </span>
                <span className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-medium">
                  Refund Policy:{" "}
                  {result.policies.refund.exists
                    ? result.policies.refund.hasClearTimeline
                      ? "Clear Window"
                      : "Missing Return Window"
                    : "Not Found"}
                </span>
              </div>
            </div>

            {/* AI Insights: Executive Summary + Predicted Daily Tickets */}
            {result.aiInsights?.available && (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
                <div>
                  <h3 className="text-lg font-bold text-slate-900 mb-2">
                    AI Diagnosis: Revenue &amp; Support Impact
                  </h3>
                  <p className="text-slate-700 leading-relaxed">
                    {result.aiInsights.executiveSummary}
                  </p>
                </div>

                {result.aiInsights.predictedDailyTickets?.length > 0 && (
                  <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl p-5">
                    <h4 className="text-sm font-bold text-amber-950 mb-3">
                      Top Repetitive Support Emails These Gaps Likely Cause Daily:
                    </h4>
                    <ul className="space-y-2 text-sm text-amber-900 list-disc pl-5">
                      {result.aiInsights.predictedDailyTickets.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Executive CRO Audit Report */}
            {result.aiInsights?.available &&
              result.aiInsights?.croOpportunities?.length > 0 && (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
                    <div>
                      <span className="text-xs font-semibold uppercase tracking-wider text-emerald-600">
                        Executive CRO Report
                      </span>
                      <h3 className="text-xl font-bold text-slate-900">
                        Top Conversion Opportunities &amp; Copy
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={copyCroReport}
                      className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold cursor-pointer shrink-0"
                    >
                      {copiedReport ? "Copied CRO Report!" : "Copy CRO Report"}
                    </button>
                  </div>

                  <div className="space-y-8">
                    {result.aiInsights.croOpportunities.map((op, i) => (
                      <div
                        key={i}
                        className="rounded-xl border border-slate-200 p-5 space-y-4 bg-slate-50/50"
                      >
                        <div>
                          <div className="text-xs font-bold uppercase text-emerald-700">
                            Opportunity {i + 1}: {op.opportunityHeadline}
                          </div>
                          <p className="text-sm text-slate-700 mt-1">
                            {op.opportunityText}
                          </p>
                        </div>

                        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                          <div className="text-xs font-bold text-slate-800">
                            Why it matters: {op.whyItMattersHeadline}
                          </div>
                          <p className="text-sm text-slate-600 mt-1">
                            {op.whyItMattersText}
                          </p>
                        </div>

                        <div className="grid sm:grid-cols-2 gap-4">
                          <div className="bg-white border border-slate-200 rounded-lg p-4 text-sm space-y-1.5">
                            <div className="text-xs font-bold uppercase text-slate-500 mb-2">
                              Recommended Desktop Copy
                            </div>
                            <p><strong>Super headline:</strong> {op.desktopCopy?.superHeadline}</p>
                            <p><strong>Headline:</strong> {op.desktopCopy?.headline}</p>
                            <p><strong>Supporting copy:</strong> {op.desktopCopy?.supportingCopy}</p>
                            <p><strong>Primary CTA:</strong> {op.desktopCopy?.primaryCta}</p>
                            <p><strong>Secondary CTA:</strong> {op.desktopCopy?.secondaryCta}</p>
                          </div>

                          <div className="bg-white border border-slate-200 rounded-lg p-4 text-sm space-y-1.5">
                            <div className="text-xs font-bold uppercase text-slate-500 mb-2">
                              Recommended Mobile Copy
                            </div>
                            <p><strong>Headline:</strong> {op.mobileCopy?.headline}</p>
                            <p><strong>Supporting copy:</strong> {op.mobileCopy?.supportingCopy}</p>
                          </div>
                        </div>

                        <div className="text-sm">
                          <div className="text-xs font-bold uppercase text-slate-500 mb-1.5">
                            Visual Build Notes
                          </div>
                          <ul className="space-y-1 text-slate-700">
                            {(op.visualBuildNotes || []).map((note, idx) => (
                              <li key={idx}>{note}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    ))}
                  </div>

                  {result.aiInsights.verificationNote && (
                    <p className="text-xs text-slate-500 border-t border-slate-100 pt-4">
                      <strong>Verification Note:</strong>{" "}
                      {result.aiInsights.verificationNote}
                    </p>
                  )}
                </div>
              )}

            {/* Prioritized Leaks */}
            <div className="space-y-4">
              <h3 className="text-xl font-bold text-slate-900">
                Prioritized Leaks Found ({result.leaks.length})
              </h3>
              {result.leaks.length === 0 ? (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-5">
                  Great job—no major structural leaks were detected on the public
                  storefront!
                </div>
              ) : (
                <div className="grid gap-4">
                  {result.leaks.map((leak, idx) => (
                    <div
                      key={idx}
                      className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm"
                    >
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        <span
                          className={`text-xs font-semibold uppercase px-2.5 py-0.5 rounded-full border ${severityBadge(
                            leak.severity
                          )}`}
                        >
                          {leak.severity}
                        </span>
                        <span className="text-xs font-medium text-slate-500">
                          {leak.category}
                        </span>
                      </div>
                      <h4 className="font-bold text-slate-900 text-base">
                        {leak.title}
                      </h4>
                      <p className="text-sm text-slate-600 mt-1">
                        <strong>Why it hurts:</strong> {leak.impact}
                      </p>
                      <p className="text-sm text-emerald-700 mt-1.5">
                        <strong>Fix:</strong> {leak.fix}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Interactive 5-Step Product Rewriter */}
            <div
              id="product-rewrite-card"
              className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wider text-emerald-600">
                    5-Step Product Copywriter
                    {result.aiInsights?.productRewrite?.priceTierUsed
                      ? ` • Tier: ${result.aiInsights.productRewrite.priceTierUsed}`
                      : ""}
                  </span>
                  <h3 className="text-xl font-bold text-slate-900">
                    Product Rewrite:{" "}
                    {pendingQuestions?.productTitle ||
                      result.aiInsights?.productRewrite?.productTitle ||
                      "Select or Paste Any Product"}
                  </h3>
                </div>
                {(pendingQuestions?.productUrl ||
                  result.aiInsights?.productRewrite?.productUrl) && (
                  <a
                    href={
                      pendingQuestions?.productUrl ||
                      result.aiInsights?.productRewrite?.productUrl
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-semibold text-emerald-700 hover:underline shrink-0"
                  >
                    View Live Product &rarr;
                  </a>
                )}
              </div>

              {/* Custom Product URL Input */}
              <div className="flex flex-col sm:flex-row gap-2 mb-5 pb-5 border-b border-slate-100">
                <input
                  type="text"
                  value={customProductUrl}
                  onChange={(e) => setCustomProductUrl(e.target.value)}
                  placeholder="Paste any product URL from this store to inspect & rewrite..."
                  className="flex-1 px-3.5 py-2 rounded-lg border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                />
                <button
                  type="button"
                  disabled={rewritingProduct}
                  onClick={() => inspectProductForQuestions()}
                  className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-300 text-slate-950 text-sm font-semibold cursor-pointer shrink-0"
                >
                  {rewritingProduct ? "Working..." : "Inspect & Rewrite"}
                </button>
              </div>
              {rewriteError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-lg p-3 text-xs mb-4">
                  <strong>Rewrite Error:</strong> {rewriteError}
                </div>
              )}

              {/* Steps 1-3: Available Facts + Missing Questions Form */}
              {pendingQuestions && (
                <form
                  onSubmit={generateFinalProductCopy}
                  className="mb-6 bg-emerald-50/60 border border-emerald-200 rounded-xl p-5 space-y-5"
                >
                  <div>
                    <div className="text-xs font-bold uppercase text-emerald-800 mb-2">
                      Step 1: Available Facts Found ({pendingQuestions.price})
                    </div>
                    {pendingQuestions.availableFacts?.length > 0 ? (
                      <ul className="text-xs text-slate-700 list-disc pl-5 space-y-1">
                        {pendingQuestions.availableFacts.map((fact, idx) => (
                          <li key={idx}>{fact}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-slate-600">
                        No detailed specs found in the initial HTML.
                      </p>
                    )}
                  </div>

                  <div className="border-t border-emerald-200/70 pt-4 space-y-3">
                    <div className="text-xs font-bold uppercase text-emerald-800">
                      Steps 2 &amp; 3: Missing — Need From You
                    </div>
                    {(pendingQuestions.questions || []).map((q, idx) => (
                      <div key={q.key}>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          {idx + 1}. {q.label}
                        </label>
                        <input
                          type="text"
                          value={userAnswers[q.key] ?? ""}
                          onChange={(e) =>
                            setUserAnswers((prev) => ({
                              ...prev,
                              [q.key]: e.target.value,
                            }))
                          }
                          placeholder={q.placeholder}
                          className="w-full px-3 py-2 rounded-lg bg-white border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                        />
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-2 pt-2">
                    <button
                      type="submit"
                      disabled={rewritingProduct}
                      className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-300 text-slate-950 text-sm font-semibold cursor-pointer"
                    >
                      {rewritingProduct ? "Writing Final Copy..." : "Step 4: Generate Final Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingQuestions(null)}
                      className="px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-600 text-sm font-medium cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {result.aiInsights?.productRewrite?.buyerObjections?.length > 0 && (
                <div className="mb-5 bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <div className="text-xs font-bold uppercase text-slate-500 mb-2">
                    Why Paid-Ad Visitors Hesitate on This Page:
                  </div>
                  <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                    {result.aiInsights.productRewrite.buyerObjections.map(
                      (obj, i) => (
                        <li key={i}>{obj}</li>
                      )
                    )}
                  </ul>
                </div>
              )}

              {result.aiInsights?.productRewrite?.rewrittenDescription && (
                <div className="relative bg-slate-900 text-slate-100 rounded-xl p-5 text-sm whitespace-pre-line leading-relaxed">
                  <button
                    type="button"
                    onClick={() =>
                      copyRewrite(
                        result.aiInsights.productRewrite.rewrittenDescription
                      )
                    }
                    className="absolute top-3 right-3 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-emerald-300 cursor-pointer"
                  >
                    {copied ? "Copied!" : "Copy Description"}
                  </button>
                  <div className="pr-28">
                    {result.aiInsights.productRewrite.rewrittenDescription}
                  </div>
                  {result.aiInsights.productRewrite.suggestedAltText && (
                    <div className="mt-4 pt-3 border-t border-slate-700 text-xs text-slate-300">
                      <strong className="text-emerald-400">
                        Suggested Image Alt Text:
                      </strong>{" "}
                      {result.aiInsights.productRewrite.suggestedAltText}
                    </div>
                  )}
                </div>
              )}

              {/* Step 5: FLAG section */}
              {result.aiInsights?.productRewrite?.flags?.length > 0 && (
                <div className="mt-4 bg-amber-50 border border-amber-200 rounded-xl p-4">
                  <div className="text-xs font-bold uppercase text-amber-900 mb-2">
                    Step 5 — FLAG (Verify Before Publishing)
                  </div>
                  <ul className="space-y-1 text-xs text-amber-900 list-disc pl-5">
                    {result.aiInsights.productRewrite.flags.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Flagged Products Table + CSV Export */}
            {result.flaggedProducts?.length > 0 && (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
                  <div>
                    <h3 className="text-xl font-bold text-slate-900">
                      Products Needing Fixes ({result.flaggedProducts.length})
                    </h3>
                    <p className="text-sm text-slate-500">
                      Showing top 15 worst products. Click Rewrite on any product or download the full CSV.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={downloadCsv}
                    className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold cursor-pointer shrink-0"
                  >
                    Download Full CSV
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-3 pr-4">Product</th>
                        <th className="py-3 pr-4">Words</th>
                        <th className="py-3 pr-4">Missing Alt</th>
                        <th className="py-3">Detected Gaps</th>
                        <th className="py-3 pl-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {result.flaggedProducts.slice(0, 15).map((p) => (
                        <tr key={p.id}>
                          <td className="py-3 pr-4 font-medium text-slate-900">
                            <a
                              href={p.url}
                              target="_blank"
                              rel="noreferrer"
                              className="hover:text-emerald-600 hover:underline"
                            >
                              {p.title}
                            </a>
                          </td>
                          <td className="py-3 pr-4 text-slate-600">{p.wordCount}</td>
                          <td className="py-3 pr-4 text-slate-600">
                            {p.missingAltCount}
                          </td>
                          <td className="py-3 text-slate-600">
                            {p.issues.join(", ")}
                          </td>
                          <td className="py-3 pl-4 text-right">
                            <button
                              type="button"
                              disabled={rewritingProduct}
                              onClick={() => inspectProductForQuestions(p.url)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 font-semibold text-xs cursor-pointer"
                            >
                              {rewritingProduct ? "..." : "Rewrite"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Bottom Lead-Gen CTA */}
            <div className="bg-slate-900 text-white rounded-2xl p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
              <div>
                <h3 className="text-xl font-bold">
                  Want These Product Leaks Fixed &amp; Your Gmail Support Automated?
                </h3>
                <p className="text-slate-300 text-sm mt-1 max-w-xl">
                  I help Shopify brands bulk-enrich weak product pages and automate
                  WISMO, Address Change, and Return/Warranty drafts directly inside
                  Gmail—without expensive helpdesk bloat.
                </p>
              </div>
              <a
                href="https://www.linkedin.com"
                target="_blank"
                rel="noreferrer"
                className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm shrink-0"
              >
                Message Me on LinkedIn
              </a>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
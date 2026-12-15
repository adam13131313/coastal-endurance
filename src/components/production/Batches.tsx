import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  sb, fmtDate, fmtDateTime, fmtGrams, massForBottles, BATCH_STATUS_LABEL, qcPayload, allGatingPassed, computeYieldStats,
  type ProductionBatch, type BatchComponent, type QcCheck, type RawMaterialLot, type QcTemplate, type QcTemplateItem, type QcState,
} from "@/lib/production";
import QcChecklist from "@/components/production/QcChecklist";
import { PRINCIPLES, STEPS } from "@/components/production/BatchGuide";

const todayISO = () => new Date().toISOString().slice(0, 10);
const sortItems = (t?: QcTemplate) => [...(t?.qc_template_items ?? [])].sort((a, b) => a.sort_order - b.sort_order);

const Batches = () => {
  const [batches, setBatches] = useState<ProductionBatch[]>([]);
  const [templates, setTemplates] = useState<QcTemplate[]>([]);
  const [releasedLots, setReleasedLots] = useState<RawMaterialLot[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [selected, setSelected] = useState<string | null>(null);
  const [batch, setBatch] = useState<ProductionBatch | null>(null);
  const [components, setComponents] = useState<BatchComponent[]>([]);
  const [checks, setChecks] = useState<QcCheck[]>([]);

  // New-batch + editing state.
  const [newBottles, setNewBottles] = useState("100");
  const [newNumber, setNewNumber] = useState("");
  const [resizeBottles, setResizeBottles] = useState("");
  const [blend, setBlend] = useState<Record<string, { actualG: string; lotId: string }>>({});
  const [yieldUnits, setYieldUnits] = useState("");
  const [inProcess, setInProcess] = useState<QcState>({});
  const [finished, setFinished] = useState<QcState>({});
  const [bestBefore, setBestBefore] = useState("");

  const yieldStats = useMemo(() => computeYieldStats(batches), [batches]);

  const inProcessItems = useMemo<QcTemplateItem[]>(() => sortItems(templates.find((t) => t.type === "in_process")), [templates]);
  const finishedItems = useMemo<QcTemplateItem[]>(() => sortItems(templates.find((t) => t.type === "finished")), [templates]);

  const loadBatches = useCallback(async () => {
    const { data } = await sb.from("production_batches").select("*").order("created_at", { ascending: false });
    setBatches((data as ProductionBatch[]) ?? []);
  }, []);

  const loadRefs = useCallback(async () => {
    const [t, l] = await Promise.all([
      sb.from("qc_templates").select("*, qc_template_items ( * )").in("type", ["in_process", "finished"]),
      sb.from("raw_material_lots").select("*, raw_materials ( name )").eq("status", "released").gt("qty_remaining", 0),
    ]);
    setTemplates((t.data as QcTemplate[]) ?? []);
    setReleasedLots((l.data as RawMaterialLot[]) ?? []);
  }, []);

  useEffect(() => {
    (async () => { setLoading(true); await Promise.all([loadBatches(), loadRefs()]); setLoading(false); })();
  }, [loadBatches, loadRefs]);

  const openDetail = useCallback(async (batchId: string) => {
    setSelected(batchId);
    const [b, c, q] = await Promise.all([
      sb.from("production_batches").select("*").eq("id", batchId).maybeSingle(),
      sb.from("batch_components").select("*, raw_materials ( name ), raw_material_lots ( supplier_lot_number, supplier )").eq("batch_id", batchId),
      sb.from("qc_checks").select("*, qc_check_items ( * )").eq("subject_type", "batch").eq("subject_id", batchId).order("performed_at", { ascending: false }),
    ]);
    const bt = (b.data as ProductionBatch) ?? null;
    const comps = (c.data as BatchComponent[]) ?? [];
    setBatch(bt);
    setComponents(comps);
    setChecks((q.data as QcCheck[]) ?? []);
    setBlend(Object.fromEntries(comps.map((cc) => [cc.id, { actualG: cc.actual_g != null ? String(cc.actual_g) : "", lotId: cc.raw_material_lot_id ?? "" }])));
    setYieldUnits(bt?.yield_units != null ? String(bt.yield_units) : "");
    setBestBefore(bt?.best_before ?? "");
    setInProcess({}); setFinished({});
  }, []);

  const refreshDetail = useCallback(async () => {
    if (selected) { await Promise.all([loadBatches(), loadRefs()]); await openDetail(selected); }
  }, [selected, loadBatches, loadRefs, openDetail]);

  const locked = batch?.status === "released" || batch?.status === "rejected";

  const createBatch = async () => {
    if (!Number(newBottles)) { toast.error("Enter how many bottles to make."); return; }
    setBusy("create");
    const { data, error } = await supabase.functions.invoke("record-batch", {
      body: { action: "create", plannedMassG: massForBottles(Number(newBottles)), batchNumber: newNumber || undefined },
    });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not create the batch."); return; }
    toast.success("Batch opened.");
    setNewNumber("");
    await loadBatches();
    const created = (data as { batch?: ProductionBatch })?.batch;
    if (created) openDetail(created.id);
  };

  const resizeBatch = async () => {
    const n = Number(resizeBottles);
    if (!Number.isFinite(n) || n <= 0) { toast.error("Enter the new bottle count."); return; }
    setBusy("resize");
    const { data, error } = await supabase.functions.invoke("record-batch", {
      body: { action: "resize", batchId: selected, plannedMassG: massForBottles(n) },
    });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not resize."); return; }
    toast.success(`Resized to ${n} bottles. Reprint the make sheet — targets have changed.`);
    setResizeBottles("");
    await loadBatches();
    refreshDetail();
  };

  const deleteBatch = async () => {
    if (!batch) return;
    if (!confirm(`Delete ${batch.batch_number}? It has not been blended, so nothing is lost. This can't be undone.`)) return;
    setBusy("delete");
    const { data, error } = await supabase.functions.invoke("record-batch", { body: { action: "delete", batchId: selected } });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not delete."); return; }
    toast.success("Batch deleted.");
    setSelected(null); setBatch(null);
    await loadBatches();
  };

  const saveBlend = async () => {
    // Actual grams are the record; a lot is optional traceability. Record any
    // ingredient with a weight, whether or not a lot is picked.
    const updates = components
      .filter((c) => blend[c.id]?.actualG !== undefined && blend[c.id]?.actualG !== "")
      .map((c) => ({ batchComponentId: c.id, actualG: Number(blend[c.id].actualG), rawMaterialLotId: blend[c.id]?.lotId || null }));
    if (!updates.length) { toast.error("Enter actual grams for at least one ingredient."); return; }
    setBusy("blend");
    const { data, error } = await supabase.functions.invoke("record-batch", { body: { action: "blend", batchId: selected, components: updates } });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not save the blend."); return; }
    toast.success(updates.some((u) => u.rawMaterialLotId) ? "Blend recorded; lot quantities decremented." : "Blend recorded.");
    refreshDetail();
  };

  const recordFill = async () => {
    if (yieldUnits === "" || !Number.isFinite(Number(yieldUnits))) { toast.error("Enter the units filled."); return; }
    setBusy("fill");
    const { data, error } = await supabase.functions.invoke("record-batch", { body: { action: "fill", batchId: selected, yieldUnits: Number(yieldUnits) } });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not record the fill."); return; }
    toast.success("Fill recorded.");
    refreshDetail();
  };

  const submitQc = async (qcType: "in_process" | "finished") => {
    const items = qcType === "in_process" ? inProcessItems : finishedItems;
    const state = qcType === "in_process" ? inProcess : finished;
    setBusy(qcType);
    const { data, error } = await supabase.functions.invoke("submit-batch-qc", { body: { batchId: selected, qcType, items: qcPayload(items, state) } });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not record QC."); return; }
    toast.success(`${qcType === "in_process" ? "In-process" : "Finished"} QC recorded (${(data as { result?: string })?.result}).`);
    refreshDetail();
  };

  const release = async (decision: "release" | "reject") => {
    setBusy("release");
    const { data, error } = await supabase.functions.invoke("release-batch", { body: { batchId: selected, decision, bestBefore: bestBefore || null } });
    setBusy(null);
    if (error || (data as { error?: string })?.error) { toast.error((data as { error?: string })?.error || "Could not update the batch."); return; }
    toast.success(decision === "release" ? "Batch released." : "Batch rejected.");
    refreshDetail();
  };

  // A clean, self-contained Batch Manufacturing Record for printing: the record
  // (header, targets, weigh-out with blanks to fill at the bench, QC, sign-off)
  // followed by the full method, so the operator has one sheet at the bench.
  const printBmr = () => {
    if (!batch) return;
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const g = (v: number | null | undefined) => (v == null ? "—" : `${Number(v).toFixed(1)} g`);
    // Weigh-out cells show up to 2 dp so small additions (rosemary 0.54 g) print as weighed.
    const g2 = (v: number | null | undefined) => (v == null ? "—" : `${fmtBlendG(Number(v))} g`);
    const targetTotal = components.reduce((t, c) => t + (Number(c.target_g) || 0), 0);
    const actualTotal = components.reduce((t, c) => t + (Number(c.actual_g) || 0), 0);
    const compRows = components.map((c) => `<tr>
        <td>${esc(c.raw_materials?.name ?? "")}</td>
        <td class="n">${g2(c.target_g)}</td>
        <td class="n">${pctOf(c.target_g, targetTotal)}</td>
        <td class="n">${c.actual_g != null ? g2(c.actual_g) : '<span class="blank"></span>'}</td>
        <td>${c.raw_material_lots?.supplier_lot_number ? esc(c.raw_material_lots.supplier_lot_number) : '<span class="blank"></span>'}</td>
        <td class="tick"></td>
      </tr>`).join("");
    const methodHtml = STEPS.map((st) => `<div class="step">
        <p class="sh"><span class="sn">${st.n}</span>${esc(st.h)}${st.tab && st.tab !== "—" ? ` <span class="tab">${esc(st.tab)}</span>` : ""}</p>
        <ul>${st.items.map((it) => `<li>${esc(it)}</li>`).join("")}</ul>
      </div>`).join("");
    const principlesHtml = PRINCIPLES.map((pr) => `<div class="pr"><strong>${esc(pr.h)}.</strong> ${esc(pr.p)}</div>`).join("");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(batch.batch_number)} BMR</title>
    <style>
      body{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:#111;margin:26px;max-width:760px;line-height:1.42}
      h1{font-size:15px;letter-spacing:.1em;text-transform:uppercase;margin:0}
      h2{font-size:11px;letter-spacing:.14em;text-transform:uppercase;margin:20px 0 6px;border-bottom:1px solid #111;padding-bottom:3px}
      .meta{margin:5px 0 0;color:#444}
      .tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px}
      .tile{border:1px solid #999;padding:6px 8px}
      .tile span{display:block;font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:#666}
      .tile strong{font-size:13px}
      table{border-collapse:collapse;width:100%;margin-top:4px}
      th,td{border:1px solid #999;padding:5px 7px;text-align:left;vertical-align:top}
      th{font-size:9px;letter-spacing:.08em;text-transform:uppercase;background:#f2f2f2}
      td.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
      td.tick{width:26px}
      .blank{display:inline-block;min-width:70px;border-bottom:1px solid #999;height:11px}
      .princ{margin-top:8px}.pr{margin:5px 0;color:#222}
      .step{margin:9px 0;break-inside:avoid}
      .sh{margin:0 0 3px;font-weight:bold}
      .sn{display:inline-block;background:#111;color:#fff;width:16px;height:16px;text-align:center;line-height:16px;margin-right:6px;font-size:10px}
      .tab{background:#eee;color:#555;font-weight:normal;font-size:9px;letter-spacing:.08em;text-transform:uppercase;padding:1px 5px;margin-left:4px}
      .step ul{margin:2px 0 0 22px;padding:0}.step li{margin:2px 0}
      .sign{margin-top:16px;display:grid;grid-template-columns:1fr 1fr;gap:10px 24px}
      .sign div{border-bottom:1px solid #999;padding:14px 2px 3px;font-size:9px;letter-spacing:.1em;text-transform:uppercase;color:#555}
      .pagebreak{page-break-before:always}
      @media print{.noprint{display:none}}
    </style></head><body>
    <h1>Batch Manufacturing Record — ${esc(batch.batch_number)}</h1>
    <p class="meta">Coastal Endurance · Field Oil · ${esc(BATCH_STATUS_LABEL[batch.status])} · operator ${esc(batch.operator ?? "—")} · opened ${esc(fmtDate(batch.created_at))}</p>
    <div class="tiles">
      <div class="tile"><span>Planned mass</span><strong>${g(batch.planned_mass_g)}</strong></div>
      <div class="tile"><span>Theoretical</span><strong>${batch.theoretical_units ?? "—"} units</strong></div>
      <div class="tile"><span>Yield</span><strong>${batch.yield_units != null ? batch.yield_units + " units" : "—"}</strong></div>
      <div class="tile"><span>Best before</span><strong>${esc(fmtDate(batch.best_before))}</strong></div>
    </div>
    <h2>Blend — weigh out in the order below</h2>
    <table><thead><tr><th>Ingredient</th><th>Target</th><th>% of batch</th><th>Actual</th><th>Lot no.</th><th>✓</th></tr></thead>
    <tbody>${compRows}
      <tr><td><strong>Total</strong></td><td class="n"><strong>${g2(targetTotal)}</strong></td><td class="n"><strong>${targetTotal > 0 ? "100.00%" : "—"}</strong></td><td class="n">${actualTotal > 0 ? "<strong>" + g2(actualTotal) + "</strong>" : ""}</td><td></td><td></td></tr>
    </tbody></table>
    <div class="sign">
      <div>Date made</div><div>Made by</div>
      <div>In-process QC pass (init.)</div><div>Units filled (yield)</div>
      <div>Finished QC pass (init.)</div><div>Best before set</div>
    </div>
    <div class="pagebreak"></div>
    <h1>Method — Field Oil batch</h1>
    <div class="princ">${principlesHtml}</div>
    <h2>Steps</h2>
    ${methodHtml}
    <p class="noprint" style="margin-top:16px"><button id="__printBtn">Print</button></p>
    </body></html>`;
    const w = window.open("", "_blank", "width=820,height=980");
    if (!w) { toast.error("Pop-up blocked — allow pop-ups for this site to print."); return; }
    w.document.write(html); w.document.close();
    // Wire the in-page Print button and offer the dialog on load. Inline onclick
    // handlers are stripped in some document.write windows, so attach from here.
    const arm = () => { const b = w.document.getElementById("__printBtn"); if (b) b.addEventListener("click", () => w.print()); };
    if (w.document.readyState === "complete") arm(); else w.addEventListener("load", arm);
  };

  const exportBmr = () => {
    if (!batch) return;
    const lines: string[] = [];
    lines.push(`BATCH MANUFACTURING RECORD — ${batch.batch_number}`, "Coastal Endurance · Field Oil", "");
    lines.push(`Status: ${BATCH_STATUS_LABEL[batch.status]}`, `Operator: ${batch.operator ?? "—"}`, `Planned mass: ${fmtGrams(batch.planned_mass_g)}`);
    lines.push(`Started: ${fmtDateTime(batch.started_at)}`, `Filled: ${fmtDateTime(batch.filled_at)}`, `Yield: ${batch.yield_units ?? "—"} units (theoretical ${batch.theoretical_units ?? "—"})`);
    lines.push(`Released: ${fmtDateTime(batch.released_at)} by ${batch.released_by ?? "—"}`, `Best before: ${fmtDate(batch.best_before)}`, "");
    const targetTotal = components.reduce((t, c) => t + (Number(c.target_g) || 0), 0);
    const actualTotal = components.reduce((t, c) => t + (Number(c.actual_g) || 0), 0);
    const gram = (v: number | null | undefined) => (v == null ? "—" : `${fmtBlendG(Number(v))} g`);
    lines.push("INGREDIENTS (target, % of batch / actual, % of recorded / lot)");
    for (const c of components) lines.push(`  ${c.raw_materials?.name ?? "—"}: ${gram(c.target_g)} (${pctOf(c.target_g, targetTotal)}) / ${gram(c.actual_g)} (${pctOf(c.actual_g, actualTotal)}) / lot ${c.raw_material_lots?.supplier_lot_number ?? "—"}`);
    lines.push("", "QC CHECKS");
    for (const q of checks) {
      lines.push(`  [${q.type}] ${q.result?.toUpperCase()} — ${fmtDateTime(q.performed_at)} by ${q.performed_by ?? "—"}`);
      for (const it of q.qc_check_items ?? []) lines.push(`     ${it.parameter}: ${it.value ?? ""}${it.passed == null ? "" : it.passed ? " ✓" : " ✗"}`);
    }
    const blobUrl = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = blobUrl; a.download = `BMR_${batch.batch_number}.txt`; a.click();
    URL.revokeObjectURL(blobUrl);
  };

  if (loading) return <p className="font-body text-muted-foreground">Loading batches…</p>;

  // ---- Detail (BMR) view ---------------------------------------------------
  if (selected && batch) {
    const targetTotal = components.reduce((s, c) => s + (Number(c.target_g) || 0), 0);
    const actualTotal = components.reduce((s, c) => s + (Number(c.actual_g) || 0), 0);
    const variancePct = batch.planned_mass_g ? ((actualTotal - batch.planned_mass_g) / batch.planned_mass_g) * 100 : 0;
    const varianceFlag = Math.abs(variancePct) > 2;
    const latestFinished = checks.find((c) => c.type === "finished");
    const finishedPassed = latestFinished?.result === "pass" && (latestFinished.qc_check_items ?? []).filter((i) => i.gating).every((i) => i.passed === true);

    return (
      <div className="max-w-[900px]" id="bmr-print">
        <button onClick={() => { setSelected(null); setBatch(null); }} className="text-sm font-body text-muted-foreground hover:text-foreground mb-4">← All batches</button>

        <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
          <div>
            <h3 className="font-typewriter text-xl uppercase tracking-wider">{batch.batch_number}</h3>
            <p className="text-sm font-body text-muted-foreground">Operator {batch.operator ?? "—"} · opened {fmtDate(batch.created_at)}</p>
          </div>
          <div className="flex items-center gap-2">
            <StatusPill status={batch.status} />
            <button onClick={printBmr} className="btn-outline text-xs px-3 py-1">Print</button>
            <button onClick={exportBmr} className="btn-outline text-xs px-3 py-1">Export</button>
          </div>
        </div>

        {locked && (
          <p className="mb-6 text-xs font-body text-muted-foreground border border-border p-3">
            This batch is {BATCH_STATUS_LABEL[batch.status].toLowerCase()} and read-only. Corrections must be made as a new batch, keeping this record intact.
          </p>
        )}

        {/* Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8 text-sm">
          <Stat label="Planned mass" value={fmtGrams(batch.planned_mass_g)} />
          <Stat label="Theoretical" value={`${batch.theoretical_units ?? "—"} units`} />
          <Stat label="Yield" value={batch.yield_units != null ? `${batch.yield_units} units` : "—"} />
          <Stat label="Best before" value={fmtDate(batch.best_before)} />
        </div>

        {batch.status === "planning" && (
          <div className="mb-8 border border-border p-4 flex flex-wrap items-end gap-3">
            <div>
              <p className="font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Resize this batch</p>
              <p className="text-xs font-body text-muted-foreground mb-2 max-w-md">Nothing is weighed yet, so you can change the size or scrap it. Once you record a blend this locks into a production record.</p>
              <div className="flex items-end gap-2">
                <label className="text-sm">
                  <span className="block font-typewriter text-[10px] uppercase tracking-widest text-muted-foreground mb-1">New bottle count</span>
                  <input inputMode="numeric" value={resizeBottles} onChange={(e) => setResizeBottles(e.target.value)} placeholder={String(batch.theoretical_units ?? "")} className="w-32 px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground tabular-nums" />
                </label>
                <button onClick={resizeBatch} disabled={busy === "resize" || !Number(resizeBottles)} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">{busy === "resize" ? "…" : "Resize"}</button>
                {Number(resizeBottles) > 0 && <span className="text-xs font-body text-muted-foreground pb-2">≈ {fmtGrams(massForBottles(Number(resizeBottles)))} of blend</span>}
              </div>
            </div>
            <span className="flex-1" />
            <button onClick={deleteBatch} disabled={busy === "delete"} className="text-xs font-typewriter uppercase tracking-wider text-muted-foreground hover:text-destructive disabled:opacity-50 pb-2">{busy === "delete" ? "…" : "Delete batch"}</button>
          </div>
        )}

        {/* Blend */}
        <Section title="Blend — actual weights & lots">
          <div className="border border-border overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm font-body">
              <thead>
                <tr className="border-b border-border">
                  <th className={`${TH} text-left`}>Ingredient</th>
                  <th className={`${TH} text-right`}>Target (g)</th>
                  <th className={`${TH} text-right`}>% of batch</th>
                  <th className={`${TH} text-right`}>Actual (g)</th>
                  <th className={`${TH} text-right`}>Actual %</th>
                  <th className={`${TH} text-left`}>Lot</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {components.map((c) => (
                  <tr key={c.id}>
                    <td className="p-3">{c.raw_materials?.name}</td>
                    <td className="p-3 text-right tabular-nums">{fmtBlendG(Number(c.target_g) || 0)}</td>
                    <td className="p-3 text-right tabular-nums text-muted-foreground">{pctOf(c.target_g, targetTotal)}</td>
                    <td className="p-3 text-right">
                      <input
                        type="number" step="any" inputMode="decimal" placeholder="g" disabled={locked}
                        value={blend[c.id]?.actualG ?? ""}
                        onChange={(e) => setBlend((b) => ({ ...b, [c.id]: { ...b[c.id], actualG: e.target.value, lotId: b[c.id]?.lotId ?? "" } }))}
                        className="w-28 px-2 py-1 border border-border bg-background text-sm text-right tabular-nums rounded-none focus:outline-none focus:ring-1 focus:ring-foreground disabled:opacity-50"
                      />
                    </td>
                    <td className="p-3 text-right tabular-nums text-muted-foreground">{pctOf(c.actual_g, actualTotal)}</td>
                    <td className="p-3">
                      <select
                        disabled={locked}
                        value={blend[c.id]?.lotId ?? ""}
                        onChange={(e) => setBlend((b) => ({ ...b, [c.id]: { ...b[c.id], lotId: e.target.value, actualG: b[c.id]?.actualG ?? "" } }))}
                        className="w-56 px-2 py-1 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground disabled:opacity-50"
                      >
                        <option value="">Lot (optional)…</option>
                        {releasedLots.filter((l) => l.raw_material_id === c.raw_material_id).map((l) => (
                          <option key={l.id} value={l.id}>lot {l.supplier_lot_number || "?"} · {l.qty_remaining}{l.unit} left</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border font-medium">
                  <td className="p-3">Total</td>
                  <td className="p-3 text-right tabular-nums">{fmtBlendG(targetTotal)}</td>
                  <td className="p-3 text-right tabular-nums">{targetTotal > 0 ? "100.00%" : "—"}</td>
                  <td className="p-3 text-right tabular-nums">{actualTotal > 0 ? fmtBlendG(actualTotal) : "—"}</td>
                  <td className="p-3 text-right tabular-nums">{actualTotal > 0 ? "100.00%" : "—"}</td>
                  <td className="p-3" />
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <p className={`text-sm font-body ${varianceFlag ? "text-destructive font-medium" : "text-muted-foreground"}`}>
              Recorded total {fmtGrams(actualTotal)} · reconciliation {variancePct >= 0 ? "+" : ""}{variancePct.toFixed(2)}%{varianceFlag ? " (outside ±2% — investigate before fill)" : ""}
            </p>
            {!locked && <button onClick={saveBlend} disabled={busy === "blend"} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">{busy === "blend" ? "…" : "Save blend"}</button>}
          </div>
          {!locked && (
            <p className="mt-2 text-xs font-body text-muted-foreground">Lots are optional — pick one to draw down inventory and build the trace, or leave it blank and just record the grams.</p>
          )}
        </Section>

        {/* Fill */}
        <Section title="Fill">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Units filled</span>
              <input type="number" disabled={locked} value={yieldUnits} onChange={(e) => setYieldUnits(e.target.value)}
                className="w-32 px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground disabled:opacity-50" />
            </label>
            {!locked && <button onClick={recordFill} disabled={busy === "fill"} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">{busy === "fill" ? "…" : "Record fill"}</button>}
          </div>
        </Section>

        {/* In-process QC */}
        {!locked && (
          <Section title="In-process QC">
            <QcChecklist items={inProcessItems} state={inProcess} onChange={(p, patch) => setInProcess((s) => ({ ...s, [p]: { value: "", passed: null, ...s[p], ...patch } }))} />
            <button onClick={() => submitQc("in_process")} disabled={busy === "in_process"} className="btn-outline text-xs px-4 py-2 mt-3 disabled:opacity-50">Record in-process QC</button>
          </Section>
        )}

        {/* Finished QC */}
        {!locked && (
          <Section title="Finished QC">
            <QcChecklist items={finishedItems} state={finished} onChange={(p, patch) => setFinished((s) => ({ ...s, [p]: { value: "", passed: null, ...s[p], ...patch } }))} />
            <button onClick={() => submitQc("finished")} disabled={busy === "finished"} className="btn-outline text-xs px-4 py-2 mt-3 disabled:opacity-50">Record finished QC</button>
            {!allGatingPassed(finishedItems, finished) && <p className="mt-2 text-xs font-body text-muted-foreground">All gating checks (*) must pass for the finished QC to pass.</p>}
          </Section>
        )}

        {/* QC history */}
        <Section title="QC history">
          {checks.length === 0 ? <p className="font-body text-muted-foreground text-sm">No checks recorded yet.</p> : (
            <div className="space-y-3">
              {checks.map((q) => (
                <div key={q.id} className="border border-border p-3">
                  <p className="text-sm font-body">
                    <span className="font-typewriter uppercase tracking-wider text-xs">{q.type.replace("_", "-")}</span>{" · "}
                    <span className={q.result === "pass" ? "text-foreground font-medium" : q.result === "fail" ? "text-destructive font-medium" : "text-muted-foreground"}>{q.result}</span>
                    {" · "}<span className="text-muted-foreground">{fmtDateTime(q.performed_at)} · {q.performed_by}</span>
                  </p>
                  <ul className="mt-2 space-y-0.5 text-xs font-body text-muted-foreground">
                    {(q.qc_check_items ?? []).map((it) => (
                      <li key={it.id}>{it.parameter}: {it.value || "—"}{it.passed == null ? "" : it.passed ? " ✓" : " ✗"}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Section>

        {/* Release */}
        {!locked && (
          <Section title="Release">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm">
                <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Best before</span>
                <input type="date" value={bestBefore} onChange={(e) => setBestBefore(e.target.value)}
                  className="px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground" />
              </label>
              <button onClick={() => release("release")} disabled={busy === "release" || !finishedPassed} className="btn-primary text-xs px-4 py-2 disabled:opacity-40">
                {busy === "release" ? "…" : "Release batch"}
              </button>
              <button onClick={() => release("reject")} disabled={busy === "release"} className="text-xs font-typewriter uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-40">Reject</button>
            </div>
            {!finishedPassed && <p className="mt-2 text-xs font-body text-muted-foreground">A passing finished QC check is required before release. Self-release: the signer is recorded even though there's no separate approver yet.</p>}
          </Section>
        )}
      </div>
    );
  }

  // ---- List view -----------------------------------------------------------
  return (
    <div className="max-w-[900px] space-y-10">
      <section className="border border-border p-4">
        <h3 className="font-typewriter text-lg uppercase tracking-wider mb-3">New batch</h3>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Bottles to make</span>
            <input type="number" value={newBottles} onChange={(e) => setNewBottles(e.target.value)}
              className="w-32 px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground" />
          </label>
          <label className="text-sm">
            <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Batch number</span>
            <input placeholder={`FO-${todayISO().replace(/-/g, "")}`} value={newNumber} onChange={(e) => setNewNumber(e.target.value)}
              className="w-44 px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground" />
          </label>
          <button onClick={createBatch} disabled={busy === "create"} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">{busy === "create" ? "…" : "Open batch"}</button>
        </div>
        <p className="mt-2 text-xs font-body text-muted-foreground">
          {Number(newBottles) > 0 && <>≈ {fmtGrams(massForBottles(Number(newBottles)))} of blend. </>}
          Seeds gram targets from the active formula. Make a few extra to cover fill loss + retains. Leave the number blank to auto-number FO-YYYYMMDD.
        </p>
      </section>

      <section>
        {yieldStats.count > 0 && (
          <div className="mb-8 border border-border p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h3 className="font-typewriter text-sm uppercase tracking-widest text-muted-foreground">Yield tracking</h3>
              <p className="text-sm font-body">
                Average fill loss <span className="font-medium">{yieldStats.avgLossPct!.toFixed(1)}%</span>
                <span className="text-muted-foreground"> across {yieldStats.count} batch{yieldStats.count === 1 ? "" : "es"}</span>
              </p>
            </div>
            <div className="border border-border divide-y divide-border">
              <div className="hidden sm:grid grid-cols-[1fr_6rem_6rem_5rem] gap-3 px-3 py-1.5 bg-secondary text-[11px] font-typewriter uppercase tracking-widest text-muted-foreground">
                <span>Batch</span><span className="text-right">Theoretical</span><span className="text-right">Filled</span><span className="text-right">Loss</span>
              </div>
              {yieldStats.rows.map((r) => (
                <div key={r.ref} className="grid grid-cols-2 sm:grid-cols-[1fr_6rem_6rem_5rem] gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
                  <span className="font-body truncate">{r.ref}</span>
                  <span className="font-body tabular-nums sm:text-right text-muted-foreground">{r.theoretical} units</span>
                  <span className="font-body tabular-nums sm:text-right">{r.yield_units} units</span>
                  <span className={`font-body tabular-nums sm:text-right ${r.lossPct > 15 ? "text-destructive" : ""}`}>{r.lossPct.toFixed(1)}%</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[11px] font-body text-muted-foreground">
              Theoretical is mass ÷ (0.9 g/ml × 30 ml) with zero loss. Real fill loss is holdup, fill variance and retains held back.
              {yieldStats.count < 3
                ? " A few more batches will show whether this is consistent enough to plan on."
                : ` Batch sizing now forecasts ${(100 - yieldStats.avgLossPct!).toFixed(0)}% of theoretical as sellable, from this average.`}
            </p>
          </div>
        )}

        <h3 className="font-typewriter text-lg uppercase tracking-wider mb-4">Batches</h3>
        {batches.length === 0 ? <p className="font-body text-muted-foreground">No batches yet.</p> : (
          <div className="border border-border divide-y divide-border">
            {batches.map((b) => (
              <button key={b.id} onClick={() => openDetail(b.id)} className="w-full text-left p-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:bg-secondary/40 transition-colors">
                <span className="font-body font-medium w-40 shrink-0">{b.batch_number}</span>
                <span className="text-sm text-muted-foreground w-28 shrink-0">{fmtGrams(b.planned_mass_g)}</span>
                <span className="text-sm text-muted-foreground w-28 shrink-0">{b.yield_units != null ? `${b.yield_units} units` : "—"}</span>
                <span className="text-sm text-muted-foreground w-28 shrink-0">{fmtDate(b.created_at)}</span>
                <StatusPill status={b.status} />
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

// Blend-table helpers. Targets show to 2 dp so small additions (rosemary 0.54 g)
// aren't rounded to a figure the operator would weigh wrongly.
const TH = "p-3 font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground font-normal";
const fmtBlendG = (n: number) => n.toLocaleString("en-AU", { maximumFractionDigits: 2 });
const pctOf = (part: number | null | undefined, total: number) =>
  part == null || !(total > 0) ? "—" : `${((Number(part) / total) * 100).toFixed(2)}%`;

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="mb-8">
    <h4 className="font-typewriter text-sm uppercase tracking-widest text-muted-foreground mb-3">{title}</h4>
    {children}
  </section>
);

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="border border-border p-3">
    <p className="font-typewriter text-[10px] uppercase tracking-widest text-muted-foreground">{label}</p>
    <p className="font-body mt-0.5">{value}</p>
  </div>
);

const StatusPill = ({ status }: { status: ProductionBatch["status"] }) => (
  <span className={`text-xs uppercase tracking-widest px-2 py-0.5 ${status === "released" ? "bg-foreground text-background" : status === "rejected" ? "bg-destructive text-destructive-foreground" : "bg-muted text-muted-foreground"}`}>
    {BATCH_STATUS_LABEL[status]}
  </span>
);

export default Batches;

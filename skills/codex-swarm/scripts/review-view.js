// The server projects every member and replay frame. No receipt verification,
// command matching or authorization logic is shipped to the page.
function reviewStage(t){return t.reviewView?.stage??(t.reviewOf||t.checkKind||t.verdict?'blocked':null);}
function executionStatus(t){return t.reviewView?.execution??t.status;}
function deliveryReady(t){return t.reviewView?.ready??(!reviewStage(t)&&t.status==='done');}
function outcomeLabel(t){
  const o=t.verdict?.outcomes||t.outcomes;
  if(!o)return '';
  const report={passed:'报告通过',failed:'报告退回',blocked:'报告受阻'}[o.report];
  const product={passed:'产品通过',failed:'产品未通过',unknown:'产品待确认',not_applicable:'不涉及产品验收'}[o.product];
  return [report,product].filter(Boolean).join(' · ');
}
// Once any member outside the group consumes its result, retrying a
// single verifier cannot safely reopen the original delivery.
function reviewConsumed(tasks,writer){
  const group=new Set([writer.id,...tasks.filter(t=>t.reviewOf===writer.id).map(t=>t.id)]);
  return tasks.some(t=>!group.has(t.id)&&t.status!=='queued'&&t.dependencies.some(id=>group.has(id)));
}

// The panel can describe eligibility. Only the engine validates the report stamp.
function partialEnabled(s){return s.partialReviews===true&&s.mode==='read-only'&&!s.independent;}
function reportWorker(t){return t?.assignment==='worker'&&!t.checkKind&&!t.reviewOf&&!t.phase&&!t.worktree&&!t.helperFor;}
function triageReviewer(s,t){return partialEnabled(s)&&t.assignment==='verifier'&&t.checkKind==='independent'&&!t.reviewOf&&!t.phase;}
function partialSource(t){
  return reportWorker(t)&&t.status==='failed'&&!!t.turn&&t.partialReport?.turn===t.turn&&!!t.partialReport.stamp;
}

if(typeof module!=='undefined')module.exports={outcomeLabel,reviewConsumed,partialEnabled,reportWorker,triageReviewer,partialSource};

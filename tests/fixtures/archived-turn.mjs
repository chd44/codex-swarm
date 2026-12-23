// Historical tests feed literal line-based RPC transcripts. Keep their old
// state shape in fixtures only. New goal admission has no legacy switch.
export async function archivedTurn(engine,goal){
  const s=engine.s;
  const {reviewProtocol,mailProtocol}=s;
  await engine.begin(goal);
  // The mock backend has only opened the first turn. Restore its historical
  // metadata before replaying any messages, commands or review submissions.
  for(const key of ['acceptanceProtocol','taskContract','initialTextCount','contractVersion'])delete s[key];
  Object.assign(s,{mailProtocol,reviewProtocol});
}

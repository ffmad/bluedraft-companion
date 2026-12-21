const topics=new Map([
  ["connections","Checking how the parts connect"],
  ["movement","Checking clearance as parts move"],
  ["surface","Checking how surfaces reflect light"],
  ["complexity","Checking how smoothly the model will run"],
  ["texture","Checking the texture layout"],
  ["geometry","Checking edges and closed surfaces"],
  ["dimensions","Checking sizes and fit"],
  ["source","Correcting the design instructions"],
  ["preview","Checking the preview render"],
]);
export function correctionLabel(topic?:string){
  return topics.get(topic??"")??"Revising the design after checks";
}

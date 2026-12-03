/* eslint no-console: "off" */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function summarize(data) {
  const up = data.frames.filter(frame => frame.phase === "up");
  const writes = data.writes.filter(event => event.phase === "up");
  const heights = data.heights.filter(event => event.time >= up[0].time && event.time <= up.at(-1).time);
  const known = new Set(data.mounts.filter(event => event.phase !== "up" && event.time < up[0].time).map(event => event.id));
  const newlyVisible = new Set(up.flatMap(frame => frame.visible.map(row => row.id)).filter(id => !known.has(id)));
  const max = values => Math.max(0, ...values);
  const round = value => Math.round(value * 100) / 100;
  const samples = [];
  const corrections = new Map();
  for (const write of writes) {
    const change = write.after - write.before;
    if (!change) continue;
    let best;
    let error = Infinity;
    for (let index = 1; index < up.length; index++) {
      const before = up[index-1], after = up[index];
      const distance = Math.min(Math.abs((after.sampledAt ?? after.time) - write.time),
        Math.abs((before.sampledAt ?? before.time) - write.time));
      if (distance > 35) continue;
      // rAF supplies a frame timestamp, which can precede a scroll write already
      // reflected in the sampled scroll position. Match the actual endpoints.
      const cost = Math.abs(before.y - write.before) + Math.abs(after.y - write.after) + distance / 100;
      if (cost < error) { error = cost; best = index; }
    }
    if (best !== undefined) corrections.set(best, (corrections.get(best) ?? 0) + change);
  }
  for (let index = 1; index < up.length; index++) {
    const before = up[index-1], after = up[index];
    const correction = corrections.get(index) ?? 0;
    const inputTravel = after.y - before.y - correction;
    // Keep comparisons between two frames where the same row intersects the readable area.
    for (const row of before.visible) {
      const match = after.visible.find(candidate => candidate.id === row.id);
      if (!match) continue;
      const movement = match.y - row.y;
      if (Math.abs(movement) < 0.1 && Math.abs(inputTravel) < 0.1) continue;
      samples.push({ id:row.id,time:after.time, previous:before.time, movement:round(movement),
        residual:round(movement + inputTravel), inputTravel:round(inputTravel), correction,
        y:after.y, rawTravel:after.y-before.y });
    }
  }
  const moving = samples.filter(sample => sample.inputTravel < -0.5);
  const reverse = moving.filter(sample => sample.movement < -2);
  const movingFrames = new Map(moving.map(sample => [sample.time, sample.time - sample.previous]));
  const frameGaps = [...movingFrames.values()].sort((a,b) => a-b);
  const allReverse = samples.filter(sample => sample.movement < -2);
  const movie = data.frames.filter(frame => frame.phase !== "setup");
  const stats = type => {
    const groups = new Map();
    for (const sample of data.sizes.filter(sample => sample.type === type && sample.height > 0)) {
      if (!groups.has(sample.id)) groups.set(sample.id, []);
      groups.get(sample.id).push(sample.height);
    }
    return { rows:groups.size, maxDelta:max([...groups.values()].map(sizes=>max(sizes)-Math.min(...sizes))) };
  };
  const repliesOnReturn = data.network.filter(reply => reply.receivedAt - data.timeOrigin >= up[0].time &&
    reply.receivedAt - data.timeOrigin <= up.at(-1).time);
  const repliesBefore = new Set(data.network.filter(reply => reply.receivedAt - data.timeOrigin < up[0].time).map(reply=>reply.url));
  return {
    input:data.downInput, nativeAnchoring:data.nativeAnchoring, from:up[0].visible.map(row=>row.id), to:up.at(-1).visible.map(row=>row.id),
    nativeTravel:round(up.at(-1).y-up[0].y-writes.reduce((sum,w)=>sum+w.after-w.before,0)),
    previouslyUnmountedNowVisible:newlyVisible.size, maxMounted:max(movie.map(row=>row.mounted)),
    mountsDuringUp:data.mounts.filter(row=>row.phase==="up").length,
    scrollWriteCount:writes.length, maxScrollWrite:max(writes.map(event=>Math.abs(event.after-event.before))),
    maxScrollHeightChange: max(up.slice(1).map((after,index)=>Math.abs(after.scrollHeight-up[index].scrollHeight))),
    heightChangeCount:heights.length, maxRowDelta:round(max(heights.map(row=>Math.abs(row.delta)))),
    directionalAnchorChoices:heights.filter(row=>row.topAnchor!==row.anchor).length,
    maxResidual:round(max(moving.map(sample=>Math.abs(sample.residual)))),
    movingFrameGapP95:round(frameGaps[Math.ceil(frameGaps.length * .95) - 1] ?? 0),
    movingFrameGapMax:round(max(frameGaps)),
    reverseFrameCount:new Set(reverse.map(sample=>sample.time)).size,
    overallReverseFrameCount:new Set(allReverse.map(sample=>sample.time)).size,
    worstResidual:moving.sort((a,b)=>Math.abs(b.residual)-Math.abs(a.residual)).slice(0,10),
    worstReverse:allReverse.sort((a,b)=>a.movement-b.movement).slice(0,10),
    gallery:stats("DIV"), videoSlot:stats("VIDEO_SLOT"), iframe:stats("IFRAME"),
    repliesOnReturn: data.network.some(reply => reply.receivedAt) ? {
      photos: repliesOnReturn.filter(reply => reply.url.includes("/uploads/")).length,
      newPhotos: repliesOnReturn.filter(reply => reply.url.includes("/uploads/") && !repliesBefore.has(reply.url)).length,
      embeds: repliesOnReturn.filter(reply => reply.url.includes("youtube-nocookie")).length,
    } : undefined,
    dpr:data.profile==="mobile"?2:1, frameSamples:up.length, heights,writes,
  };
}
for (const path of process.argv.slice(2)) {
  const summary={};
  for (const file of readdirSync(path).filter(name=>/^(current|direction|geometry)(-mobile)?\.json$/.test(name))) {
    summary[file.slice(0,-5)] = summarize(JSON.parse(readFileSync(join(path,file))));
  }
  writeFileSync(join(path,"summary.json"),JSON.stringify(summary,null,2));
  for (const [label, result] of Object.entries(summary)) {
    const {heights: _heights,writes: _writes,worstResidual,worstReverse,...numbers}=result;
    console.log(path,label,JSON.stringify({...numbers,worstReverse:worstReverse[0],worstResidual:worstResidual[0]}));
  }
}

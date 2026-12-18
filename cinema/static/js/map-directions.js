import syllables from "../assets/road-pinyin.json" with { type: "json" };

// road-pinyin.json groups GB 2312 Han characters by their tone-free
// Mandarin-Latin transliteration. No separate translation service is needed.
const pinyin = new Map();
for (const [sound, characters] of Object.entries(syllables)) {
  for (const character of characters) pinyin.set(character, sound);
}

const compass = {
  东: "east", 南: "south", 西: "west", 北: "north",
  东北: "northeast", 东南: "southeast", 西北: "northwest", 西南: "southwest",
};
const roadTypes = {
  高速公路: "Expressway", 高速: "Expressway", 大道: "Avenue", 大街: "Street", 胡同: "Hutong",
  隧道: "Tunnel", 立交桥: "Interchange", 路: "Road", 街: "Street", 桥: "Bridge", 巷: "Lane",
};
const placeNames = {
  奥林匹克: "Olympic", 长安: "Chang'an", 东长安: "East Chang'an", 西长安: "West Chang'an",
  西安: "Xi'an", 北京站: "Beijing Station", 长春: "Changchun",
};
const han = /\p{Script=Han}/u;
const text = value => typeof value === "string" ? value.trim() : "";

function englishRoad(name) {
  if (!han.test(name)) return name;
  if (/^(无名道路?|未知道路?|内部道路|无名路|无)$/.test(name)) return "";
  const exit = name.match(/(入口|出口)$/)?.[1];
  const main = exit ? name.slice(0, -exit.length) : name;
  const service = main.endsWith("辅路");
  const road = main.replace(/辅路$/, "");
  const type = Object.keys(roadTypes).find(key => road.endsWith(key));
  const stem = type ? road.slice(0, -type.length) : road;
  const romanized = [...stem].map(ch => pinyin.get(ch) ?? ch).join("");
  if (han.test(romanized)) return ""; // Never offer a partial or guessed street name.
  const base = placeNames[stem] || romanized.charAt(0).toUpperCase() + romanized.slice(1);
  const ramp = exit && (exit === "入口" ? "Entrance" : "Exit");
  return [base, service ? "Service Road" : roadTypes[type], ramp].filter(Boolean).join(" ");
}

const maneuvers = [
  [/掉头|调头/, "make a U-turn"],
  [/离开环岛|驶出环岛/, "exit the roundabout"],
  [/进入环岛/, "enter the roundabout"],
  [/左后方|向左急转/, "turn sharply left"],
  [/右后方|向右急转/, "turn sharply right"],
  [/左前方|稍向左|稍左转/, "bear left"],
  [/右前方|稍向右|稍右转/, "bear right"],
  [/靠左|保持左侧/, "keep left"],
  [/靠右|保持右侧/, "keep right"],
  [/左转|向左拐/, "turn left"],
  [/右转|向右拐/, "turn right"],
  [/进入辅路|驶入辅路/, "take the service road"],
  [/进入主路|驶入主路/, "join the main road"],
  [/进入匝道|上匝道/, "take the ramp"],
  [/人行横道|斑马线/, "use the crosswalk"],
  [/过天桥|上天桥/, "take the footbridge"],
  [/过地下通道|过地道/, "take the underpass"],
  [/直行/, "continue straight"],
  [/到达终点|到达目的地/, "arrive at the destination"],
];

function maneuver(step, tail) {
  const actions = [step.action, step.assistantAction, step.assistant_action, tail].map(text);
  const turn = actions.map(action => maneuvers.find(([pattern]) => pattern.test(action))?.[1]).find(Boolean);
  if (!turn || !/^(turn|keep|bear|continue)/.test(turn)) return turn;
  const lane = actions.join(" ").match(/(进入|驶入|沿)(辅路|主路|匝道)/);
  if (!lane) return turn;
  const road = { 辅路: "service road", 主路: "main road", 匝道: "ramp" }[lane[2]];
  return turn + (lane[1] === "沿" ? " on the " : " onto the ") + road;
}

// Prefer AMap's structured fields. Some walking steps only have an instruction,
// e.g. "Walk northwest along Olympic Road for 159 m, then bear right."
export function routeInstruction(step, mode, language) {
  const instruction = text(step.instruction);
  if (language === "zh") return instruction || text(step.action) || "继续前行";
  if (instruction && !han.test(instruction)) return instruction;

  const street = instruction.match(/沿着?(.+?)(?=[向往朝]正?[东西南北]|途[经径]|行驶|步行|[，,])/u)?.[1];
  const road = englishRoad(text(step.road) || street || "");
  const bearing = text(step.orientation).match(/^[向往朝]?正?([东西]?[南北]|[东西])(?:方向)?$/)?.[1]
    || instruction.match(/[向往朝]正?([东西]?[南北]|[东西])/)?.[1];
  const direction = compass[bearing];
  const measured = instruction.match(/(\d+(?:\.\d+)?)\s*(公里|千米|米|km|m)/i);
  const metres = Number(step.distance);
  const distance = Number.isFinite(metres) && metres > 0 ? metres + " m"
    : measured ? measured[1] + (/公里|千米|km/i.test(measured[2]) ? " km" : " m") : "";
  const tail = measured ? instruction.slice(measured.index + measured[0].length) : instruction;
  const turn = maneuver(step, tail);
  if (!direction && !road && !distance) {
    return turn ? turn[0].toUpperCase() + turn.slice(1) + "." : "Follow the highlighted route.";
  }
  const verb = mode === "driving" ? "Drive" : "Walk";
  const movement = [verb, direction, road && "along " + road, distance && "for " + distance].filter(Boolean).join(" ");
  return movement + (turn ? ", then " + turn : "") + ".";
}

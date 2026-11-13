import { AGENT_BY_ID, type AgentId } from "@/config/agents";

/**
 * How each of the ten team members looks in the 3D office. Pure data (no three.js), so it is tested.
 * One style for everyone: papercraft, natural adult proportions, a wrap top in the agent's own accent
 * colour. What differs is the person: skin, hair, build, and one prop that shows the role.
 */

export type HairStyle = "bun" | "crop" | "bob" | "beanie" | "curls" | "long" | "waves" | "ponytail" | "sweep";
export type RoleProp = "headset" | "charts" | "blueprints" | "laptop" | "checklist" | "badge" | "notebook" | "folder" | "clipboard" | "toolkit";

export interface PersonLook {
  /** Body shape: narrower or broader shoulders. */
  build: "slim" | "broad";
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  iris: string;
  lips: string;
  /** The wrap top: the agent's accent colour. */
  top: string;
  collar: string;
  sash: string;
  trousers: string;
  /** Outer layer for the cool seasons. */
  jacket: string;
  /** The thing that shows the role. */
  prop: RoleProp;
  headset?: boolean;
  glasses?: boolean;
  beard?: boolean;
  earrings?: boolean;
  /** A pencil behind the ear. */
  pencil?: boolean;
  /** A security badge on a lanyard. */
  badge?: boolean;
  /** Colour of a knitted hat. */
  hat?: string;
}

const accent = (id: AgentId) => AGENT_BY_ID[id].color;
const CREAM = "#f6ead6";
const INDIGO = "#2f3558";

export const CAST: Record<AgentId, PersonLook> = {
  maya: { build: "slim", skin: "#d39c78", hair: "#2b1c15", hairStyle: "bun", iris: "#5b3a22", lips: "#b9645a", top: accent("maya"), collar: CREAM, sash: "#2f3a66", trousers: INDIGO, jacket: "#3b4a7a", prop: "headset", headset: true },
  arjun: { build: "broad", skin: "#b27c57", hair: "#17120f", hairStyle: "crop", iris: "#3c2616", lips: "#a8664f", top: accent("arjun"), collar: CREAM, sash: "#22304f", trousers: "#2a2f45", jacket: "#27375f", prop: "charts", glasses: true },
  lena: { build: "slim", skin: "#f0cdae", hair: "#c59a3c", hairStyle: "bob", iris: "#4a6a8a", lips: "#c8766c", top: accent("lena"), collar: CREAM, sash: "#3a2f66", trousers: "#2e2b4a", jacket: "#463a7a", prop: "blueprints", pencil: true },
  kai: { build: "broad", skin: "#e2b891", hair: "#3a2a20", hairStyle: "beanie", iris: "#4a2f1c", lips: "#b9735e", top: accent("kai"), collar: CREAM, sash: "#5a3418", trousers: "#33302e", jacket: "#5a3d26", prop: "laptop", hat: "#2f3a66" },
  rosa: { build: "slim", skin: "#8d5a3b", hair: "#120c0a", hairStyle: "curls", iris: "#2e1a10", lips: "#8a4238", top: accent("rosa"), collar: CREAM, sash: "#1c4a3a", trousers: "#23302c", jacket: "#1f5a48", prop: "checklist", glasses: true },
  omar: { build: "broad", skin: "#b9825a", hair: "#241a14", hairStyle: "crop", iris: "#3a2516", lips: "#a06650", top: accent("omar"), collar: CREAM, sash: "#22272f", trousers: "#262a31", jacket: "#2c333d", prop: "badge", beard: true, badge: true },
  priya: { build: "slim", skin: "#b47a54", hair: "#1e130e", hairStyle: "long", iris: "#3a2214", lips: "#a8504c", top: accent("priya"), collar: CREAM, sash: "#5a1f3a", trousers: "#35233a", jacket: "#6a2a4a", prop: "notebook", earrings: true },
  leo: { build: "broad", skin: "#f1d0b0", hair: "#8a4b22", hairStyle: "waves", iris: "#4f6f4a", lips: "#c07e6a", top: accent("leo"), collar: CREAM, sash: "#5a4812", trousers: "#3a3426", jacket: "#5f4f1c", prop: "folder" },
  sam: { build: "slim", skin: "#d6a07a", hair: "#8e8e94", hairStyle: "ponytail", iris: "#4a3a2a", lips: "#b06a5e", top: accent("sam"), collar: CREAM, sash: "#124a4c", trousers: "#23333a", jacket: "#155a5c", prop: "clipboard" },
  hana: { build: "slim", skin: "#e8b98f", hair: "#3b2314", hairStyle: "sweep", iris: "#5a3a20", lips: "#c06c62", top: accent("hana"), collar: CREAM, sash: "#27236a", trousers: "#2a2848", jacket: "#35308a", prop: "toolkit", headset: true },
};

/** Names of the props, for labels and screen readers. */
export const PROP_LABEL: Record<RoleProp, string> = {
  headset: "headset", charts: "charts", blueprints: "blueprints", laptop: "laptop with a node map", checklist: "checklist",
  badge: "security badge", notebook: "notebook", folder: "folder", clipboard: "clipboard", toolkit: "small toolkit",
};

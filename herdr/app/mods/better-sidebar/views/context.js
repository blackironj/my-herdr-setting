import { run, setShared, shared } from "herdr";

export const ENV_COLORS = {
  indiv: { accent: "#60a5fa", text: "#60a5fa", bg: "#60a5fa1e", label: "Indiv" },
  work: { accent: "#e3814f", text: "#e3814f", bg: "#e3814f22", label: "Work" },
};

export function hasSplitContext() {
  const ctx = shared("my.context");
  return Boolean(shared("my.wsl")) || ctx === "indiv" || ctx === "work";
}

export function activeContext() {
  if (!hasSplitContext()) return "all";
  const value = shared("my.context");
  return value === "indiv" || value === "work" || value === "all" ? value : "all";
}

export function wslMachineName() {
  return shared("my.wsl")?.machine || "wsl";
}

export function isWorkMachine(machine) {
  return Boolean(machine);
}

export function matchesContext(machine, ctx = activeContext()) {
  if (ctx === "indiv") return !isWorkMachine(machine);
  if (ctx === "work") return isWorkMachine(machine);
  return true;
}

export function agentMachineOf(agent, spaceById) {
  const space = spaceById?.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

export function jumpToAgentWithContext(agent, isWork) {
  const ctx = activeContext();
  if ((ctx === "work" && !isWork) || (ctx === "indiv" && isWork)) {
    const next = isWork ? "work" : "indiv";
    setShared("my.context", next);
    try {
      localStorage.setItem("my.context", next);
    } catch {}
  }
  run("pane.focus", { pane: agent.pane });
}

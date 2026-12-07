import { run, setShared, shared } from "herdr";

export function contextItems() {
  const published = shared("my.contexts")?.items;
  return Array.isArray(published) ? published : [];
}

export function hasSplitContext() {
  return contextItems().length > 0;
}

export function activeContextId() {
  if (!hasSplitContext()) return "all";
  const items = contextItems();
  const value = shared("my.context");
  if (value === "all") return "all";
  if (value === "indiv") return items.find((c) => !c.machine)?.id ?? "all";
  if (value === "work") return items.find((c) => Boolean(c.machine))?.id ?? "all";
  return items.some((c) => c.id === value) ? value : "all";
}

export function selectedContext(id = activeContextId()) {
  if (id === "all") return null;
  return contextItems().find((c) => c.id === id) ?? null;
}

export function contextForMachine(machine) {
  const m = machine ?? null;
  return (
    contextItems().find((c) => (c.machine ?? null) === m) ?? {
      id: m ?? "local",
      label: m ?? "This computer",
      sub: m ?? "Local",
      machine: m,
      color: m ? "#e3814f" : "#60a5fa",
    }
  );
}

export function matchesContext(machine, id = activeContextId()) {
  if (id === "all") return true;
  const ctx = selectedContext(id);
  if (!ctx) return true;
  return (ctx.machine ?? null) === (machine ?? null);
}

export function agentMachineOf(agent, spaceById) {
  const space = spaceById?.get(agent.space);
  if (space) return space.machine ?? null;
  return agent.address.includes("/") ? agent.address.split("/")[0] : null;
}

export function jumpToAgentWithContext(agent, machine) {
  const target = contextForMachine(machine);
  const current = activeContextId();
  if (current !== "all" && current !== target.id) {
    setShared("my.context", target.id);
    try {
      localStorage.setItem("my.context", target.id);
    } catch {}
  }
  run("pane.focus", { pane: agent.pane });
}

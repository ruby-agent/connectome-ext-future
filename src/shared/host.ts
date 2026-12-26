/**
 * What the package reads of the host's framework, given to each module by
 * the host's `setFramework` (connectome-host calls it on every extension
 * module after creating the framework). Everything is read duck-typed and
 * guarded: a method an older framework lacks reads as "can't say", never as
 * a throw into a gather or a tool call.
 */
type ContextManagerLike = {
  getSummariesInRange?: (opts: { fromMs?: number; toMs?: number; level?: number }) => Array<{ id: string; sourceIds?: string[] }>;
  getSummary?: (id: string) => { id: string; sourceIds?: string[] } | null;
};

type FrameworkLike = {
  getPrimaryAgentName?: () => string | null;
  getAllAgents?: () => Array<{ name: string; getContextManager?: () => ContextManagerLike | null | undefined }>;
};

export class HostLink {
  private framework: FrameworkLike | null = null;

  constructor(private readonly configuredPrimary?: string) {}

  setFramework(framework: unknown): void {
    this.framework = framework as FrameworkLike;
  }

  get attached(): boolean {
    return this.framework !== null;
  }

  /**
   * The agent whose list this is: the extension config's
   * `primaryAgent`, else the framework's primary, else its only agent.
   */
  primary(): string | undefined {
    if (this.configuredPrimary) return this.configuredPrimary;
    try {
      const name = this.framework?.getPrimaryAgentName?.();
      if (name) return name;
      const agents = this.framework?.getAllAgents?.() ?? [];
      return agents.length === 1 ? agents[0]!.name : undefined;
    } catch {
      return undefined;
    }
  }

  contextManager(agentName: string | undefined): ContextManagerLike | undefined {
    if (!agentName) return undefined;
    try {
      return this.framework?.getAllAgents?.().find((a) => a.name === agentName)?.getContextManager?.() ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether compression has summarised a row: an L1 summary names it among
   * its sources. Used to tell a placed copy the agent no longer reads in
   * full from one it does.
   */
  summarised(agentName: string | undefined, rowId: string, atMs: number): boolean {
    try {
      const cm = this.contextManager(agentName);
      if (!cm?.getSummariesInRange) return false;
      const listed = cm.getSummariesInRange({ fromMs: atMs, toMs: atMs, level: 1 });
      return listed.some((s) => {
        const ids = s.sourceIds ?? cm.getSummary?.(s.id)?.sourceIds ?? [];
        return ids.includes(rowId);
      });
    } catch {
      return false;
    }
  }
}

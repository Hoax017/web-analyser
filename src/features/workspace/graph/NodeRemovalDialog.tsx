import { useState } from "react";
import { EyeOff, Loader2, Trash2 } from "lucide-react";

import { graphApi } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { messages, plural, useT } from "@/i18n";
import { errorMessage } from "@/lib/tauri";
import { useGraphStore } from "@/stores/graphStore";
import type { NodeGroup, ProjectId } from "@/types/domain";

/**
 * Asks how to remove nodes from the graph: hide them (reversible, display only)
 * or delete them (their links are deleted and they are unpinned).
 */
export function NodeRemovalDialog({
  projectId,
  nodes,
  onClose,
}: {
  projectId: ProjectId;
  nodes: readonly NodeGroup[];
  onClose: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<"hide" | "delete" | null>(null);

  const run = async (action: "hide" | "delete") => {
    setBusy(action);
    const store = useGraphStore.getState();
    try {
      let deletedLinks = 0;
      for (const node of nodes) {
        if (action === "hide") {
          await graphApi.hideNode(projectId, node);
          store.hide(node);
        } else {
          deletedLinks += await graphApi.deleteNode(projectId, node);
          store.removeNode(node);
        }
      }
      const m = messages();
      toast.success(
        action === "hide"
          ? plural(m.graph.nodesHidden, nodes.length)
          : m.graph.nodesDeleted({
              blocks: plural(m.graph.blocks, nodes.length),
              links: plural(m.graph.links, deletedLinks),
            }),
      );
      onClose();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const first = nodes[0];
  return (
    <Dialog open={nodes.length > 0} onOpenChange={(open) => !open && busy === null && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t.graph.removeTitle}</DialogTitle>
          <DialogDescription>
            {nodes.length === 1 && first ? (
              <span dir="ltr" className="break-all font-mono">
                {first.method} {first.host}
                {first.path}
              </span>
            ) : (
              plural(t.graph.blocks, nodes.length)
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
          <li>
            <span className="font-medium text-primary">{t.graph.hide}</span> — {t.graph.hideHint}
          </li>
          <li>
            <span className="font-medium text-destructive">{t.graph.delete}</span> — {t.graph.deleteHint}
          </li>
        </ul>
        <DialogFooter className="gap-2">
          <Button variant="ghost" disabled={busy !== null} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button disabled={busy !== null} onClick={() => void run("hide")}>
            {busy === "hide" ? <Loader2 className="animate-spin" /> : <EyeOff />} {t.graph.hide}
          </Button>
          <Button variant="destructive" disabled={busy !== null} onClick={() => void run("delete")}>
            {busy === "delete" ? <Loader2 className="animate-spin" /> : <Trash2 />} {t.graph.delete}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

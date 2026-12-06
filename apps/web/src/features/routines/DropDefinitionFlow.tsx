import { dialectOf, type EngineId } from "@dpilot/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useLocation } from "wouter";
import { definitionKeys, useDefinitionApply, useDefinitionPreview } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import { parseExplorerPath } from "../explorer/paths.ts";
import { leaveWithoutAsking } from "../schema/LeaveGuard.tsx";
import { useOpenInEditor } from "../schema/open-in-editor.ts";
import { ReviewFlow } from "../schema/ReviewFlow.tsx";
import {
  DEFINITION_LABELS,
  type DefinitionObject,
  definitionRequest,
  dropRedirect,
  objectLabel,
} from "./definition-model.ts";

interface DropDefinitionFlowProps {
  object: DefinitionObject;
  engine: EngineId;
  /** The version the screen showed, so a drop of something changed since is refused. */
  version: string | null;
  onClose: () => void;
}

/** Drop a view or routine: name it, preview the DROP, then apply. Never CASCADE. */
export function DropDefinitionFlow({ object, engine, version, onClose }: DropDefinitionFlowProps) {
  const { target, db } = object;
  const [step, setStep] = useState<"ask" | "review" | { stale: string }>("ask");
  // ReviewFlow reports a stale version, then cancels; the cancel must not close the stale notice.
  const stale = useRef(false);
  const [, navigate] = useLocation();
  const client = useQueryClient();
  const preview = useDefinitionPreview(target, db);
  const apply = useDefinitionApply(target, db);
  const openInEditor = useOpenInEditor(target, db);
  const label = DEFINITION_LABELS[object.kind];
  const request = definitionRequest({ op: "drop", object, version });

  if (step === "review") {
    return (
      <ReviewFlow
        load={() => preview.mutateAsync(request)}
        run={(confirmed) => apply.mutateAsync({ ...request, confirmed })}
        applyLabel={`Drop ${label}`}
        onOpenInEditor={openInEditor}
        onStale={(text) => {
          stale.current = true;
          setStep({ stale: text });
        }}
        onCancel={() => {
          if (!stale.current) onClose();
        }}
        onDone={() => {
          onClose();
          const here = parseExplorerPath(window.location.pathname + window.location.search);
          const to = dropRedirect(here, object);
          // Any unsaved edit belongs to the object that is now gone, so it isn't worth asking.
          if (to !== null) leaveWithoutAsking(() => navigate(to));
        }}
      />
    );
  }
  if (step !== "ask") {
    return (
      <Modal title={`The ${label} changed`} onClose={onClose}>
        {(close) => (
          <>
            <p role="alert" className="mt-3 border-l-2 border-down pl-4">
              {step.stale}
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" onClick={close} className={buttonClass.secondary}>
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  void client.invalidateQueries({ queryKey: definitionKeys.all(target, db) });
                  close();
                }}
                className={buttonClass.primary}
              >
                Reload
              </button>
            </div>
          </>
        )}
      </Modal>
    );
  }
  const where = object.schema === null ? db : `${db} · ${object.schema}`;
  const name = objectLabel(object);
  return (
    <Modal title={`Drop ${label}`} onClose={onClose}>
      {(close) => (
        <>
          <p className="mt-3">
            Drop <span className="font-mono font-semibold break-all">{name}</span> from {where}?
          </p>
          <p className="mt-3 border-l-2 border-down pl-4">
            {`Dropping removes this ${label}. It can't be undone.`}{" "}
            {dialectOf(engine) === "postgres"
              ? "If other objects depend on it, the server refuses the drop."
              : "Views and routines that use it stop working."}
          </p>
          <p className="mt-3 text-sm text-slate">
            Dpilot shows the exact statement before anything runs.
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" onClick={close} className={buttonClass.secondary}>
              Cancel
            </button>
            <button type="button" onClick={() => setStep("review")} className={buttonClass.danger}>
              Preview drop
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

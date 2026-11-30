import type { Dialect } from "@dpilot/shared";
import { SqlEditor } from "../sql/SqlEditor.tsx";

const NO_SCHEMA: Record<string, string[]> = {};
const never = () => false;
const nothing = () => {};

interface TriggerBodyEditorProps {
  dialect: Dialect;
  value: string;
  onChange: (value: string) => void;
}

/** The M3 SQL editor with its run shortcuts switched off; loaded only when a trigger is edited. */
export default function TriggerBodyEditor({ dialect, value, onChange }: TriggerBodyEditorProps) {
  return (
    <SqlEditor
      value={value}
      dialect={dialect}
      schema={NO_SCHEMA}
      errorRange={null}
      onChange={onChange}
      onRunSelection={nothing}
      onRunAll={nothing}
      onCancel={never}
    />
  );
}

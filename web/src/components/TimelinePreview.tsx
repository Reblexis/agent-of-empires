import { descriptionRest, doneSentence, windowLabel } from "../lib/sessionTask";
import type { TaskNode } from "../lib/taskTree";
import { TaskCardBody, TaskRing } from "./TaskRowParts";

/** Whether a session on the task or inside it needs his answer. */
function needsYou(node: TaskNode): boolean {
  return node.sessions.some((s) => s.signal === "answer") || node.parts.some(needsYou);
}

export function TimelineRing({ node }: { node: TaskNode }) {
  return <TaskRing percent={node.percent} done={node.done} running={node.working > 0} needsYou={needsYou(node)} />;
}

export function TimelinePreview({ node, details }: { node: TaskNode; details?: string[] }) {
  const { task } = node;
  const hasParts = node.parts.length > 0;
  const description = descriptionRest(task.description);
  return (
    <TaskCardBody
      fullCriteria
      number={task.number}
      title={task.title}
      ring={<TimelineRing node={node} />}
      progress={`${node.percent}% done${hasParts ? ` · ${node.partsDone} of ${node.parts.length} parts` : ""}`}
      doneWhen={task.doneWhen ? doneSentence(task.doneWhen) : null}
      lines={
        details ??
        [windowLabel(task.startDate, task.dueDate), task.responsible ?? "", node.main?.title ?? ""].filter(Boolean)
      }
      more={description}
    />
  );
}

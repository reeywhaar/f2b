import type { ReactNode } from "react";

import { messageOf } from "@app/api/transport";
import { Boundary } from "@app/components/Boundary";
import { Button } from "@app/components/Button";
import { DummyLines } from "@app/components/Dummy";
import { Heading } from "@app/components/Heading";

/**
 * A section of a settings page: its name, then what is set, or a shape where it will be while
 * it is read, or a sentence and a retry when it could not be.
 *
 * Changing what is set is never done in place: a section offers a button that opens a dialog,
 * and nothing applies until that dialog's Save.
 */
export function Panel({
  title,
  filter,
  intro,
  actions,
  state,
  dummy,
  children,
}: {
  title: string;
  /**
   * What narrows the section, across from its name, and under it where the two do not fit.
   * Outside the wait: a field that went while the narrowed list loaded would go from under the
   * typing.
   */
  filter?: ReactNode;
  /** What the section is, in a sentence or two under its name. */
  intro?: ReactNode;
  /**
   * The commands it offers. Beside the intro at the far edge where there is room; on a phone
   * across from the section's name, so the intro has the full width rather than running a word
   * a line beside them.
   */
  actions?: ReactNode;
  /** The query this section is waiting on, if it waits on one. */
  state?: {
    isPending: boolean;
    isError: boolean;
    error?: unknown;
    refetch: () => void;
  };
  dummy?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      {intro || actions ? (
        <div className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2">
          <Heading className="col-start-1 row-start-1">{title}</Heading>
          {actions ? (
            <div className="col-start-2 row-start-1 flex flex-wrap justify-end gap-2 sm:row-start-2">
              {actions}
            </div>
          ) : null}
          {intro ? (
            <p className="col-span-2 row-start-2 max-w-3xl text-sm text-muted sm:col-span-1">
              {intro}
            </p>
          ) : null}
        </div>
      ) : filter ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <Heading className="">{title}</Heading>
          {filter}
        </div>
      ) : (
        <Heading>{title}</Heading>
      )}
      <Boundary what={title} onReset={() => state?.refetch()}>
        {state?.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-accent">
              {title} could not be read. {messageOf(state.error)}
            </p>
            <Button onClick={() => state.refetch()}>Try again</Button>
          </div>
        ) : state?.isPending ? (
          (dummy ?? <DummyLines />)
        ) : (
          children
        )}
      </Boundary>
    </section>
  );
}

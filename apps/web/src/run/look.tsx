/** The small look of a picture that goes along. It is drawn from the file of the person and comes from no address. */
import { useEffect, useRef } from "react";

export function Look({
  look,
  name,
  className,
}: {
  readonly look: ImageBitmap | null;
  /** What a screen reader says in its place. */
  readonly name: string;
  readonly className: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (look !== null) canvas.current?.getContext("2d")?.drawImage(look, 0, 0);
  }, [look]);
  return (
    <canvas
      ref={canvas}
      role="img"
      aria-label={name}
      width={look?.width ?? 1}
      height={look?.height ?? 1}
      className={className}
    />
  );
}

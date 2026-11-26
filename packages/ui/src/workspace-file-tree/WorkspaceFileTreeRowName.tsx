import { Fragment } from "react";

/**
 * 行名渲染。
 *
 * 移植自 ZCode `WorkspaceFileTreeRowName.tsx`：compact folders 合并出的
 * `a/b/c` 名字把 `/` 单独淡化显示，路径感更清晰。
 */
export function WorkspaceFileTreeRowName({
  name,
  className,
  slashClassName,
}: {
  name: string;
  className?: string;
  slashClassName?: string;
}) {
  const segments = name.split("/");
  if (segments.length <= 1) {
    return <span className={className}>{name}</span>;
  }

  return (
    <span className={className}>
      {segments.map((segment, index) => (
        <Fragment key={`${segment}-${index}`}>
          {index > 0 ? <span className={slashClassName}>/</span> : null}
          <span>{segment}</span>
        </Fragment>
      ))}
    </span>
  );
}

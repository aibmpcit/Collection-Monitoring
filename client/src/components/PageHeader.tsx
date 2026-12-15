import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  actions?: ReactNode;
  /** Kept for older callers; no longer shown. */
  eyebrow?: string;
  /** One plain line under the title. */
  description?: ReactNode;
  actionsTopRight?: boolean;
  footer?: ReactNode;
}

// Plain header: title, an optional line under it, and actions on the right. The eyebrow label is no longer shown.
export function PageHeader({ title, actions, description, actionsTopRight = false, footer }: PageHeaderProps) {
  if (actionsTopRight) {
    return (
      <header className="page-header">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
          <div className="min-w-0">
            <h1 className="page-title">{title}</h1>
            {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
          </div>
          {actions && <div className="text-right [&>div]:text-right">{actions}</div>}
        </div>
        {footer && <div className="mt-3">{footer}</div>}
      </header>
    );
  }
  return (
    <header className="page-header">
      <div className="page-header-row">
        <div className="min-w-0">
          <h1 className="page-title">{title}</h1>
          {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
    </header>
  );
}

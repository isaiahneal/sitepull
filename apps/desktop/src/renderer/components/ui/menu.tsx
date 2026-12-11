import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { ReactNode } from 'react';

import { cn } from '../../lib/utils.js';

interface MenuProps {
  /** Accessible content of the trigger button. */
  readonly trigger: ReactNode;
  readonly triggerClassName: string;
  readonly triggerLabel?: string | undefined;
  readonly triggerTitle?: string | undefined;
  readonly disabled?: boolean;
  readonly align?: 'start' | 'center' | 'end';
  readonly children: ReactNode;
}

/** A compact dropdown of actions, anchored to a toolbar button. */
export function Menu({
  trigger,
  triggerClassName,
  triggerLabel,
  triggerTitle,
  disabled = false,
  align = 'end',
  children,
}: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger
        disabled={disabled}
        aria-label={triggerLabel}
        title={triggerTitle}
        className={cn(triggerClassName, 'data-[popup-open]:bg-white/[0.085]')}
      >
        {trigger}
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="z-[80] outline-none" sideOffset={6} align={align}>
          <BaseMenu.Popup className="menu-popup min-w-[220px] rounded-[10px] border border-white/[0.1] bg-[#16171c] p-1 shadow-[0_18px_50px_rgba(0,0,0,.55)] outline-none">
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

interface MenuItemProps {
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export function MenuItem({ icon, label, detail, disabled = false, onSelect }: MenuItemProps) {
  return (
    <BaseMenu.Item
      disabled={disabled}
      onClick={onSelect}
      label={label}
      className="flex h-8 select-none items-center gap-2.5 rounded-[7px] px-2.5 text-[12px] text-zinc-300 outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-white/[0.07] data-[highlighted]:text-zinc-100 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-zinc-450"
    >
      {icon}
      <span className="flex-1 whitespace-nowrap">{label}</span>
      {detail ? <span className="text-[11px] tabular-nums text-zinc-500">{detail}</span> : null}
    </BaseMenu.Item>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator className="mx-1.5 my-1 h-px bg-white/[0.07]" />;
}

import {
  BadgeCheck,
  CheckCircle2,
  ChefHat,
  ClipboardList,
  Receipt,
  Users,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import type { TableStatus } from '../types/saas';

export interface TableStatusMeta {
  status: TableStatus;
  label: string;
  shortHint: string;
  icon: LucideIcon;
  /** Semantic AA text color for status label & inline icon */
  textClass: string;
  /** Subtle tinted square container behind the status icon */
  iconTileClass: string;
  /** Optional subtle hairline card border accent when table needs staff action */
  cardBorderClass: string;
  /** True when staff action is typically needed soon */
  needsAttention: boolean;
}

export const TABLE_STATUS_ORDER: TableStatus[] = [
  'available',
  'occupied',
  'order_pending',
  'preparing',
  'served',
  'bill_pending',
  'payment_completed',
];

export const TABLE_STATUS_META: Record<TableStatus, TableStatusMeta> = {
  available: {
    status: 'available',
    label: 'Available',
    shortHint: 'Ready for guests',
    icon: CheckCircle2,
    textClass: 'text-[#15803D]',
    iconTileClass: 'bg-green-50 border-green-200 text-[#15803D]',
    cardBorderClass: 'border-[#E5E2DC]',
    needsAttention: false,
  },
  occupied: {
    status: 'occupied',
    label: 'Occupied',
    shortHint: 'Guests seated',
    icon: Users,
    textClass: 'text-blue-700',
    iconTileClass: 'bg-blue-50 border-blue-200 text-blue-700',
    cardBorderClass: 'border-[#E5E2DC]',
    needsAttention: false,
  },
  order_pending: {
    status: 'order_pending',
    label: 'Ordering',
    shortHint: 'New order waiting',
    icon: ClipboardList,
    textClass: 'text-amber-700',
    iconTileClass: 'bg-amber-50 border-amber-200 text-amber-700',
    cardBorderClass: 'border-amber-300',
    needsAttention: true,
  },
  preparing: {
    status: 'preparing',
    label: 'Preparing',
    shortHint: 'Cooking in kitchen',
    icon: ChefHat,
    textClass: 'text-orange-700',
    iconTileClass: 'bg-orange-50 border-orange-200 text-orange-700',
    cardBorderClass: 'border-[#E5E2DC]',
    needsAttention: false,
  },
  served: {
    status: 'served',
    label: 'Served',
    shortHint: 'Food delivered',
    icon: Utensils,
    textClass: 'text-sky-700',
    iconTileClass: 'bg-sky-50 border-sky-200 text-sky-700',
    cardBorderClass: 'border-[#E5E2DC]',
    needsAttention: false,
  },
  bill_pending: {
    status: 'bill_pending',
    label: 'Bill Pending',
    shortHint: 'Awaiting payment',
    icon: Receipt,
    textClass: 'text-red-700',
    iconTileClass: 'bg-red-50 border-red-200 text-red-700',
    cardBorderClass: 'border-red-300',
    needsAttention: true,
  },
  payment_completed: {
    status: 'payment_completed',
    label: 'Paid',
    shortHint: 'Ready to clear',
    icon: BadgeCheck,
    textClass: 'text-emerald-700',
    iconTileClass: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    cardBorderClass: 'border-[#E5E2DC]',
    needsAttention: false,
  },
};

export function getTableStatusMeta(status: TableStatus): TableStatusMeta {
  return TABLE_STATUS_META[status] || TABLE_STATUS_META.available;
}

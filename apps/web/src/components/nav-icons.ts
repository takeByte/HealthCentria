/** Presentation only: the icon this app draws next to each screen in the menu. */
import type { ComponentType } from 'react';
import {
  Bell,
  CalendarCheck,
  CalendarDays,
  ClipboardList,
  DatabaseBackup,
  FileText,
  History,
  LayoutDashboard,
  Megaphone,
  Plus,
  Settings,
  Sparkles,
  UserCog,
  UserRound,
  Users,
} from 'lucide-react';

export type NavIcon = ComponentType<{
  size?: number | string;
  className?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}>;

export const SCREEN_ICONS: Record<string, NavIcon | undefined> = {
  'patient-dashboard': LayoutDashboard,
  'patient-services': CalendarDays,
  'patient-book-appointment': Plus,
  'patient-appointments': CalendarCheck,
  'patient-records': ClipboardList,
  'patient-activity': History,
  'patient-assistant': Sparkles,
  'patient-announcements': Megaphone,
  'patient-notifications': Bell,
  'patient-profile': UserRound,
  'patient-settings': Settings,
  'staff-dashboard': LayoutDashboard,
  'staff-appointments': CalendarCheck,
  'staff-patients': Users,
  'staff-walk-in': ClipboardList,
  'staff-services': CalendarDays,
  'staff-announcements': Megaphone,
  'staff-notifications': Bell,
  'staff-assistant': Sparkles,
  'staff-activity': History,
  'staff-reports': FileText,
  'staff-profile': UserRound,
  'admin-dashboard': LayoutDashboard,
  'admin-activity': History,
  'admin-staff-accounts': UserCog,
  'admin-backups': DatabaseBackup,
  'admin-settings': Settings,
};

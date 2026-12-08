/**
 * 画面の印（アイコン）。中身は lucide（ISC。THIRD_PARTY_NOTICES.md）で、lucide に無い編集用の印（工具・範囲・フェードの取っ手など）だけ手描きの線を残す。
 * 大きさと線の太さは CSS 変数 --icon-size（既定 14px）・--icon-stroke（既定 1.6）で決まる（規則は native-mg.css の `:where(svg.ui-icon)`）。
 * size・strokeWidth を渡した時だけ、その要素の変数を上書きする。規則は詳細度 0 なので、既存の「.foo svg { width }」がこれまでどおり勝つ。
 */
import type { CSSProperties } from 'react';
import {
  Archive, ArrowDown, ArrowUp, Bell, BookOpen, Captions, Check, ChevronDown, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight,
  Coffee, Columns2, Command, Download, Ellipsis, ExternalLink, Eye, EyeOff, FastForward, FileText, Film, Folder, GitBranch, GripVertical,
  Hand, HardDrive, History, House, Image, Keyboard, Link, ListChecks, LoaderCircle, Magnet, Maximize, Menu, MessageCircle, Minimize, Monitor,
  Moon, MousePointer2, Music, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRight, Pause, PenLine, Play, Plus, Presentation,
  RectangleHorizontal, RectangleVertical, Redo2, RefreshCw, Rewind, Save, Scissors, Search, Send, Settings, Settings2, Shapes, SkipBack,
  SkipForward, SlidersHorizontal, Sparkles, Square, Sun, Trash2, Type, Undo2, Upload, Volume1, VolumeX, X, CircleHelp, CircleMinus,
  type LucideIcon,
  Minus,
} from 'lucide-react';

const LUCIDE = {
  // 束 F0 で足した名前（仕様の括弧内が lucide の名前）
  slides: Presentation, archive: Archive, bell: Bell, settings: Settings2, help: CircleHelp, command: Command, keyboard: Keyboard,
  book: BookOpen, external: ExternalLink, download: Download, disk: HardDrive, coffee: Coffee, remove: CircleMinus, monitor: Monitor,
  loader: LoaderCircle, branch: GitBranch, compare: Columns2, adjust: SlidersHorizontal, todo: ListChecks, history: History, send: Send,
  // 束 A で足した名前（文字の記号「−」の置き換え）
  minus: Minus,
  // 前からある名前
  folder: Folder, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight, undo: Undo2, redo: Redo2,
  save: Save, 'panel-left-close': PanelLeftClose, 'panel-left-open': PanelLeftOpen, search: Search, plus: Plus,
  portrait: RectangleVertical, landscape: RectangleHorizontal, square: Square, message: MessageCircle, trash: Trash2, sun: Sun, moon: Moon,
  gear: Settings, home: House, music: Music, captions: Captions, script: FileText, play: Play, pause: Pause, 'skip-back': SkipBack,
  'skip-forward': SkipForward, 'step-back': ChevronFirst, 'step-forward': ChevronLast, rewind: Rewind, 'fast-forward': FastForward,
  eye: Eye, 'eye-off': EyeOff, scissors: Scissors, cursor: MousePointer2, magnet: Magnet, pen: PenLine, check: Check, x: X,
  volume: Volume1, mute: VolumeX, 'hand-tool': Hand, sparkles: Sparkles, 'panel-left': PanelLeft, 'panel-right': PanelRight, type: Type,
  image: Image, shapes: Shapes, film: Film, sliders: SlidersHorizontal, question: CircleHelp, 'arrow-up': ArrowUp, 'arrow-down': ArrowDown,
  export: Upload, grip: GripVertical, refresh: RefreshCw, maximize: Maximize, minimize: Minimize, rows: Menu, link: Link, more: Ellipsis,
} satisfies Record<string, LucideIcon>;

/** lucide に同じ意味の印が無い、編集用の手描きの線（24 の格子）。 */
const PATHS = {
  ellipse: 'M3 12a9 6 0 1 0 18 0 9 6 0 1 0-18 0Z',
  'range-start': 'M11 4H5v16h6M14 8l5 4-5 4',
  'range-end': 'M13 4h6v16h-6M10 8l-5 4 5 4',
  'go-range-start': 'M10 4H4v16h6M20 12H9m4-4-4 4 4 4',
  'go-range-end': 'M14 4h6v16h-6M4 12h11m-4-4 4 4-4 4',
  'remove-gap': 'M4 8h5v8H4zM15 8h5v8h-5zM11 12h2',
  'remove-close': 'M4 8h4v8H4zM16 8h4v8h-4zM8 12h8m-6-2 2 2-2 2m4-4-2 2 2 2',
  transcript: 'M4 5h16M4 10h10M4 15h7M16 12v8M13 16l3 4 3-4',
  'roll-tool': 'M12 4v16M3 12h6m-3-3-3 3 3 3m9-3h6m-3-3 3 3-3 3',
  'slide-tool': 'M3 5h18M3 19h18M8 9h8v6H8zM2 12h3m14 0h3',
  'rate-tool': 'M3 5v14M21 5v14M6 12h12m-3-3 3 3-3 3m-6-6-3 3 3 3',
  'slip-tool': 'M4 5h16v14H4zM7 12h10m-7-3-3 3 3 3m4-6 3 3-3 3',
  'rect-mask-tool': 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M7 8h10v8H7z',
  'ellipse-mask-tool': 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M12 8a5 4 0 1 0 0 8 5 4 0 0 0 0-8z',
  'title-tool': 'M3 4h18v16H3zM7 9V7h10v2M12 7v9m-2 0h4',
  'layout-wide': 'M3 4h18v16H3zM15 4v10M3 14h18',
  'layout-tall': 'M3 4h18v16H3zM14 4v16M3 14h11',
  ripple: 'M3 12h7M7 8l3 4-3 4M21 12h-7M17 8l-3 4 3 4',
  'fade-handle': 'M3 5h18L12 19z',
} as const;

type IconName = keyof typeof LUCIDE | keyof typeof PATHS;

/** 使える名前の全部（試験と、呼ぶ側の一覧づくりに使う）。 */
export const ICON_NAMES = [...Object.keys(LUCIDE), ...Object.keys(PATHS)] as IconName[];

const DEFAULT_SIZE = 14;
const DEFAULT_STROKE = 1.6;
/** 回る印（読み込み中）。動きは状態表示なので可。prefers-reduced-motion と data-reduce-motion では CSS が止める。 */
const SPINNING = new Set<IconName>(['loader']);

export interface IconProps {
  name: IconName;
  /** 省略時は CSS の --icon-size（既定 14px）。 */
  size?: number;
  filled?: boolean;
  /** 省略時は CSS の --icon-stroke（既定 1.6）。 */
  strokeWidth?: number;
  className?: string;
}

export function Icon({ name, size, filled = false, strokeWidth, className }: IconProps) {
  const style: Record<string, string> = {};
  if (size !== undefined) style['--icon-size'] = `${size}px`;
  if (strokeWidth !== undefined) style['--icon-stroke'] = String(strokeWidth);
  const classes = ['ui-icon', SPINNING.has(name) ? 'ui-icon-spin' : '', className ?? ''].filter(Boolean).join(' ');
  const common = {
    className: classes, width: size ?? DEFAULT_SIZE, height: size ?? DEFAULT_SIZE, strokeWidth: strokeWidth ?? DEFAULT_STROKE,
    fill: filled ? 'currentColor' : 'none', stroke: filled ? 'none' : 'currentColor', 'aria-hidden': true as const, focusable: 'false' as const,
    style: style as CSSProperties,
  };
  if (name in LUCIDE) {
    const Glyph: LucideIcon = LUCIDE[name as keyof typeof LUCIDE];
    return <Glyph {...common} />;
  }
  return (
    <svg {...common} viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name as keyof typeof PATHS]} />
    </svg>
  );
}

export type { IconName };

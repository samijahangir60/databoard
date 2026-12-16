import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { playPopSound } from '../utils/sound';

interface BubbleButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  children: React.ReactNode;
}

interface Ripple {
  id: number;
  x: number;
  y: number;
}

export function BubbleButton({
  variant = 'primary',
  size = 'md',
  className = '',
  onClick,
  disabled,
  children,
  type = 'button',
  ...rest
}: BubbleButtonProps) {
  const [ripples, setRipples] = useState<Ripple[]>([]);

  const variantClasses: Record<NonNullable<BubbleButtonProps['variant']>, string> = {
    primary:
      'bg-[#065F46] text-white hover:bg-[#047857] shadow-[0_8px_20px_-6px_rgba(6,95,70,0.45)] border border-emerald-950/10',
    accent:
      'bg-[#F97316] text-white hover:bg-[#EA580C] shadow-[0_8px_20px_-6px_rgba(249,115,22,0.45)] border border-orange-700/10',
    secondary:
      'bg-white/85 text-slate-800 hover:bg-white border border-slate-200/90 shadow-xs',
    ghost: 'bg-transparent text-slate-700 hover:bg-slate-900/5 border border-transparent',
    danger: 'bg-red-600 text-white hover:bg-red-700 border border-red-700/15',
  };

  const sizeClasses: Record<NonNullable<BubbleButtonProps['size']>, string> = {
    sm: 'px-3 py-1.5 text-xs min-h-[34px]',
    md: 'px-4 py-2 text-sm min-h-[40px]',
    lg: 'px-6 py-2.5 text-sm min-h-[44px]',
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    playPopSound();

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX ? e.clientX - rect.left : rect.width / 2;
    const y = e.clientY ? e.clientY - rect.top : rect.height / 2;
    const id = Date.now() + Math.random();
    setRipples((prev) => [...prev.slice(-3), { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 450);

    onClick?.(e);
  };

  return (
    <motion.button
      type={type}
      disabled={disabled}
      onClick={handleClick}
      whileHover={disabled ? undefined : { scale: 1.02 }}
      whileTap={disabled ? undefined : { scaleX: 1.05, scaleY: 0.93 }}
      transition={{ type: 'spring', stiffness: 520, damping: 24 }}
      className={`relative overflow-hidden inline-flex items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 disabled:opacity-45 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...(rest as Record<string, unknown>)}
    >
      {ripples.map((r) => (
        <motion.span
          key={r.id}
          aria-hidden="true"
          initial={{ scale: 0, opacity: 0.4 }}
          animate={{ scale: 4, opacity: 0 }}
          transition={{ duration: 0.42, ease: 'easeOut' }}
          style={{
            left: r.x,
            top: r.y,
            width: 36,
            height: 36,
            marginLeft: -18,
            marginTop: -18,
          }}
          className="pointer-events-none absolute rounded-full bg-white/40"
        />
      ))}
      <span className="relative z-10 inline-flex items-center gap-2">{children}</span>
    </motion.button>
  );
}

import { motion, useReducedMotion } from 'framer-motion';

const PARTICLES = [
  { id: 1, x: '10%', y: '18%', size: 12, color: 'rgba(6, 95, 70, 0.14)', duration: 15 },
  { id: 2, x: '28%', y: '72%', size: 18, color: 'rgba(249, 115, 22, 0.12)', duration: 19 },
  { id: 3, x: '48%', y: '24%', size: 10, color: 'rgba(16, 185, 129, 0.16)', duration: 13 },
  { id: 4, x: '74%', y: '64%', size: 22, color: 'rgba(6, 95, 70, 0.10)', duration: 21 },
  { id: 5, x: '86%', y: '22%', size: 14, color: 'rgba(249, 115, 22, 0.13)', duration: 17 },
  { id: 6, x: '62%', y: '86%', size: 12, color: 'rgba(16, 185, 129, 0.14)', duration: 16 },
];

export function AmbientBackdrop() {
  const reduceMotion = useReducedMotion();

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden ambient-mesh"
    >
      {PARTICLES.map((p) => (
        <motion.div
          key={p.id}
          className="absolute rounded-full blur-[1px]"
          style={{
            left: p.x,
            top: p.y,
            width: p.size,
            height: p.size,
            backgroundColor: p.color,
          }}
          animate={
            reduceMotion
              ? undefined
              : {
                  y: [0, -18, 6, 0],
                  x: [0, 10, -8, 0],
                  opacity: [0.55, 0.85, 0.6, 0.55],
                }
          }
          transition={{
            duration: p.duration,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
      ))}
    </div>
  );
}

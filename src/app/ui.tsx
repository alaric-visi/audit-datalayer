import React from 'react';
import { ArrowLeft } from 'lucide-react';

export function cn(...classes: (string | boolean | undefined | null)[]): string {
    return classes.filter(Boolean).join(' ');
}

// Minimal Button component compatible with Tailwind CSS
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'default' | 'outline' | 'secondary' | 'ghost' | 'destructive';
    size?: 'default' | 'sm' | 'lg' | 'icon';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className = '', variant = 'default', size = 'default', children, ...props }, ref) => {
    const baseStyles =
        'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-display text-base font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:pointer-events-none disabled:opacity-50';

    const variantStyles = {
        default: 'bg-ink text-ground hover:bg-soft',
        outline: 'border border-control bg-transparent text-ink hover:border-ink hover:bg-card',
        secondary: 'bg-panel text-ink hover:bg-line',
        ghost: 'text-ink hover:bg-panel',
        destructive: 'bg-bad text-card hover:bg-ink',
    }[variant];

    const sizeStyles = {
        default: 'h-11 px-6',
        sm: 'h-9 px-4 text-sm',
        lg: 'h-12 px-8',
        icon: 'h-10 w-10',
    }[size];

    return (
        <button ref={ref} className={cn(baseStyles, variantStyles, sizeStyles, className)} {...props}>
            {children}
        </button>
    );
});
Button.displayName = 'Button';

// Minimal Input component
export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(({ className = '', type = 'text', ...props }, ref) => {
    return (
        <input
            type={type}
            ref={ref}
            className={cn(
                'flex h-11 w-full rounded-lg border border-control bg-card px-3 py-2 text-base text-ink placeholder:text-muted focus:outline-2 focus:outline-offset-1 focus:outline-ink disabled:cursor-not-allowed disabled:opacity-50',
                className,
            )}
            {...props}
        />
    );
});
Input.displayName = 'Input';

// Minimal Textarea component
export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className = '', ...props }, ref) => {
    return (
        <textarea
            ref={ref}
            className={cn(
                'flex min-h-[80px] w-full rounded-lg border border-control bg-card px-3 py-2 text-base text-ink placeholder:text-muted focus:outline-2 focus:outline-offset-1 focus:outline-ink disabled:cursor-not-allowed disabled:opacity-50',
                className,
            )}
            {...props}
        />
    );
});
Textarea.displayName = 'Textarea';

export const CopyButton: React.FC<{ text: string }> = ({ text }) => {
    const [state, setState] = React.useState<'idle' | 'copied' | 'failed'>('idle');
    const copy = () =>
        // Missing on plain http, where the text can still be selected by hand.
        (navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('unavailable'))).then(
            () => setState('copied'),
            () => setState('failed'),
        );
    return (
        <div className="flex items-center gap-3">
            <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                Copy code
            </Button>
            <span role="status" className="text-xs text-soft">
                {state === 'copied' && 'Copied'}
                {state === 'failed' && "Couldn't copy. Select the code and copy it instead."}
            </span>
        </div>
    );
};

export interface BackToToolsProps {
    href?: string;
    label?: string;
    className?: string;
    projectId?: string;
}

export const BackToTools: React.FC<BackToToolsProps> = ({ href = '/', label = 'Back', className = '' }) => {
    return (
        <a href={href} className={cn('inline-flex items-center gap-2 text-muted hover:text-ink transition-colors', className)}>
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{label}</span>
        </a>
    );
};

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

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className = '', variant = 'default', size = 'default', children, ...props }, ref) => {
        const baseStyles = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50";
        
        const variantStyles = {
            default: "bg-white text-black hover:bg-white/90",
            outline: "border border-white/20 bg-transparent text-white hover:bg-white/10",
            secondary: "bg-white/10 text-white hover:bg-white/20",
            ghost: "hover:bg-white/10 text-white",
            destructive: "bg-red-600 text-white hover:bg-red-700",
        }[variant];

        const sizeStyles = {
            default: "h-10 px-4 py-2",
            sm: "h-9 rounded-md px-3",
            lg: "h-11 rounded-md px-8",
            icon: "h-10 w-10",
        }[size];

        return (
            <button
                ref={ref}
                className={cn(baseStyles, variantStyles, sizeStyles, className)}
                {...props}
            >
                {children}
            </button>
        );
    }
);
Button.displayName = 'Button';

// Minimal Input component
export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
    ({ className = '', type = 'text', ...props }, ref) => {
        return (
            <input
                type={type}
                ref={ref}
                className={cn(
                    "flex h-10 w-full rounded-md border border-white/20 bg-transparent px-3 py-2 text-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-white/30 disabled:cursor-not-allowed disabled:opacity-50",
                    className
                )}
                {...props}
            />
        );
    }
);
Input.displayName = 'Input';

// Minimal Textarea component
export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className = '', ...props }, ref) => {
    return (
        <textarea
            ref={ref}
            className={cn(
                "flex min-h-[80px] w-full rounded-md border border-white/20 bg-transparent px-3 py-2 text-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-white/30 disabled:cursor-not-allowed disabled:opacity-50",
                className
            )}
            {...props}
        />
    );
});
Textarea.displayName = 'Textarea';

export interface BackToToolsProps {
    href?: string;
    label?: string;
    className?: string;
    projectId?: string;
}

export const BackToTools: React.FC<BackToToolsProps> = ({
    href = '/',
    label = 'Back',
    className = '',
}) => {
    return (
        <a
            href={href}
            className={cn(
                'inline-flex items-center gap-2 text-white/60 hover:text-white transition-colors',
                className
            )}
        >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{label}</span>
        </a>
    );
};

// Minimal toast notification hook
interface ToastOptions {
    title: string;
    description?: string;
    variant?: 'default' | 'destructive';
}

export function useToast() {
    const toast = ({ title, description, variant }: ToastOptions) => {
        // Fallback to console / alert or custom UI in standalone environments
        if (typeof window !== 'undefined') {
            if (variant === 'destructive') {
                console.warn(`[Toast Error] ${title}: ${description || ''}`);
            } else {
                console.log(`[Toast] ${title}: ${description || ''}`);
            }
        }
    };

    return { toast };
}

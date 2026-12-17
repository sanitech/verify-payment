import { createLogger, format, transports, Logger } from 'winston';
import 'winston-daily-rotate-file';

const { combine, timestamp, printf, errors, colorize } = format;

// JSON.stringify that cannot throw. Logging an axios error used to crash with "Converting circular structure to
// JSON" (error -> request -> socket -> ...), which hid the real failure and turned it into a generic HTTP 500.
function safeStringify(value: unknown, indent?: number): string {
    const seen = new WeakSet<object>();
    try {
        return JSON.stringify(
            value,
            function (this: any, key: string, val: any) {
                if (typeof val === 'bigint') return val.toString();
                if (val instanceof Error) {
                    return { name: val.name, message: val.message, code: (val as any).code };
                }
                if (key === 'request' || key === 'socket' || key === 'agent') return '[omitted]';
                if (key === 'config' && val && typeof val === 'object') {
                    return { url: val.url, method: val.method };
                }
                if (key === 'response' && val && typeof val === 'object' && 'status' in val) {
                    const data = typeof val.data === 'string' ? val.data.slice(0, 300) : undefined;
                    return { status: val.status, statusText: val.statusText, data };
                }
                if (val && typeof val === 'object') {
                    if (seen.has(val)) return '[Circular]';
                    seen.add(val);
                }
                return val;
            },
            indent
        );
    } catch (err: any) {
        return `[unserialisable log metadata: ${err?.message || err}]`;
    }
}

// 🎨 Fancy Console Format with Emojis and Timestamp
const emojiFormat = printf(info => {
    const { level, message, timestamp, stack, ...meta } = info;

    const emojis: Record<string, string> = {
        info: 'ℹ️ ',
        warn: '⚠️ ',
        error: '❌',
        debug: '🐛',
    };

    const emoji = emojis[level] || '';
    let log = `${emoji}[${timestamp}] ${level.toUpperCase()}: ${message}`;

    if (stack) {
        log += `\n🔍 Stack:\n${stack}`;
    }

    const { service, ...rest } = meta;
    const extraMeta = Object.keys(rest).length > 0 ? rest : null;

    if (extraMeta) {
        const formatted = safeStringify(extraMeta, 2).replace(/^/gm, '   › ');
        log += `\n📦 Metadata:\n${formatted}`;
    }

    return log;
});

// 📝 Plain Format for File Logging
const fileFormat = printf(({ level, message, timestamp, stack, ...meta }) => {
    let log = `[${timestamp}] ${level.toUpperCase()}: ${message}`;
    if (stack) log += `\n${stack}`;
    if (Object.keys(meta).length > 0) {
        log += `\n${safeStringify(meta, 2)}`;
    }
    return log;
});

const isServerless = process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.CLOUDFLARE_RUNTIME === "true";

const fileTransports: any[] = [];
if (!isServerless) {
    fileTransports.push(
        new transports.DailyRotateFile({
            filename: 'logs/error-%DATE%.log',
            datePattern: 'YYYY-MM-DD',
            level: 'error',
            maxSize: '5m',
            maxFiles: '14d',
            format: combine(
                errors({ stack: true }),
                timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
                fileFormat
            )
        }),
        new transports.DailyRotateFile({
            filename: 'logs/combined-%DATE%.log',
            datePattern: 'YYYY-MM-DD',
            maxSize: '5m',
            maxFiles: '14d',
            format: combine(
                timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
                fileFormat
            )
        })
    );
}

// 🧠 Main Winston Logger
const logger = createLogger({
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    format: combine(
        errors({ stack: true }),
        timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        fileFormat
    ),
    defaultMeta: { service: 'verifier-api' },
    transports: [
        new transports.Console({
            format: combine(
                colorize(),
                timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
                emojiFormat
            )
        }),
        ...fileTransports
    ],
    exitOnError: false
});

// ➕ Optional stream for morgan logging
interface CustomLogger extends Omit<Logger, 'stream'> {
    stream?: { write(message: string): void };
}

const customLogger = logger as unknown as CustomLogger;
customLogger.stream = {
    write: (message: string) => {
        logger.info(message.trim());
    }
};

export default customLogger;

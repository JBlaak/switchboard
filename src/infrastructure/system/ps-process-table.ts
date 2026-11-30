/**
 * The process table, read with `ps`: every process's pid, parent and full
 * command line. Nothing of it is kept or sent on; the Touch ID watch reads it
 * for the `op` and `ssh` processes waiting on 1Password.
 */
import {execFile} from 'node:child_process';
import type {Process} from '../../domain/onepassword/touch-id';
import type {ProcessTable} from '../../application/ports/touch-id';

export class PsProcessTable implements ProcessTable {
    public list(): Promise<Process[]> {
        return new Promise((resolve, reject) => {
            execFile(
                '/bin/ps',
                ['-axww', '-o', 'pid=,ppid=,command='],
                {maxBuffer: 16 * 1024 * 1024},
                (error, stdout) => (error ? reject(error) : resolve(parsePs(stdout))),
            );
        });
    }
}

/** `ps -o pid=,ppid=,command=` output, one process a line. */
export function parsePs(stdout: string): Process[] {
    const processes: Process[] = [];
    for (const line of stdout.split('\n')) {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        if (match) processes.push({pid: Number(match[1]), parent: Number(match[2]), command: match[3]!.trim()});
    }
    return processes;
}

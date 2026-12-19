
// StragetyRunJob
// Published by: Node Scheduler (every 5 mins) or admin trigger 
// Consumed by: Python strategy engine

export interface StrategyRunJob {
    jobType: 'STRATEGY_RUN';
    userId: string;
    userEmail: string;
    strategyName: string;
    encryptedCredentials: string; // Encrypted credentials for the strategy to access necessary resources
    autoTrading: boolean; 
    triggeredBy: 'NODE_SCHEDULER' | 'ADMIN' | 'USER';
    timestamp: string; 
} 



// Notification Job
// Future use: email/SMS alert
export interface NotificationJob {
    jobType: 'NOTIFY';
    userId: string;
    channel: 'EMAIL' | 'WEBHOOK';
    subject: string;
    body: string;
    timestamp: string;
}


// Manual order job
// Published by: the approve endpoint, after the user confirmed with their password
// Consumed by: Python engine (manual-orders queue). The job only points at the proposal. The engine
// reads the real order parameters from the proposal document and checks paramsHash.
export interface ManualOrderJob {
    jobType: 'MANUAL_ORDER';
    proposalId: string;
    userId: string;
    paramsHash: string;
    timestamp: string;
}

export type AnyJob = StrategyRunJob | NotificationJob | ManualOrderJob;

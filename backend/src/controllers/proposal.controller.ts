import { Request, Response } from "../http";
import { assertObjectId } from "../utils/pagination";
import {
    approveInput, approveProposal, createProposal, getOpenProposal, getProposal, rejectProposal,
} from "../services/orderProposal.service";

export const createProposalHandler = async (req: Request, res: Response): Promise<void> => {
    const proposal = await createProposal(req.user!.userId, req.body);
    res.status(201).json({ success: true, data: { proposal } });
};

export const openProposalHandler = async (req: Request, res: Response): Promise<void> => {
    res.json({ success: true, data: { proposal: await getOpenProposal(req.user!.userId) } });
};

export const getProposalHandler = async (req: Request, res: Response): Promise<void> => {
    const proposal = await getProposal(req.user!.userId, assertObjectId(req.params.id, "proposal id"));
    res.json({ success: true, data: { proposal } });
};

export const approveProposalHandler = async (req: Request, res: Response): Promise<void> => {
    const { password } = approveInput.parse(req.body);
    const proposal = await approveProposal(req.user!.userId, assertObjectId(req.params.id, "proposal id"), password);
    res.json({ success: true, data: { proposal } });
};

export const rejectProposalHandler = async (req: Request, res: Response): Promise<void> => {
    const proposal = await rejectProposal(req.user!.userId, assertObjectId(req.params.id, "proposal id"));
    res.json({ success: true, data: { proposal } });
};
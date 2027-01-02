import { PredictionPoolABI } from "./PredictionPool";
import { PredictionPoolFactoryABI } from "./PredictionPoolFactory";

// createPool runs the new pool's initialize(), so a revert can carry the pool's own error.
export const CreatePoolABI = [
  ...PredictionPoolFactoryABI,
  ...PredictionPoolABI.filter((item) => item.type === "error" && item.name === "InitialDepositTooSmall"),
];

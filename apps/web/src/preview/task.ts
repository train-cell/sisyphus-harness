/** The goal of the next run, while a person writes it. Another page can put a beginning there, and leaving the first page does not lose it. */
import { create } from "zustand";

interface Task {
  readonly goal: string;
  readonly write: (goal: string) => void;
}

export const useTask = create<Task>()((set) => ({
  goal: "",
  write: (goal) => set({ goal }),
}));

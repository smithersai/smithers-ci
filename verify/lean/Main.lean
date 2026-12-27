import Policy
import Replay

def main (args : List String) : IO Unit := do
  if args == ["replay"] then return ← Replay.vectors
  for i in [:16] do
    let bit := fun (n : Nat) => i.testBit n
    IO.println (writeAllowed (bit 0) (bit 1) (bit 2) (bit 3))

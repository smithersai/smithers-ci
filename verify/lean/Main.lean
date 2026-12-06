import Policy

def main : IO Unit := do
  for i in [:16] do
    let bit := fun (n : Nat) => i.testBit n
    IO.println (writeAllowed (bit 0) (bit 1) (bit 2) (bit 3))

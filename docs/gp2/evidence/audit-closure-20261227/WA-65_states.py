"""WA-65: does figure 7 (request states) show the transitions that the contract can make?
Every quantity move of the contract is applied to every reachable request of 1 to 5 units, and the status is derived with the rule of
chaincode/shipment/src/supply/model.ts (deriveRequestStatus, copied below). The resulting arrows are compared with the figure.
Moves: allocate (fifo.ts), dispatch (phase02.ts), receive (phase04.ts), found, settle, reissue (outbound.ts), settle a waiting
quantity (phase04.ts), approved cancellation (phase01.ts). Usage: python3 WA-65_states.py <07-request-states.mmd>"""
import re, sys
U, R, T, D, C, S, X = range(7)      # unallocated, reserved, in transit, disputed, received, settled, cancelled


def status(q, approved):
    if sum(q[:4]) == 0:
        if q[C] == approved: return 'ClosedFulfilled'
        if q[X] == approved: return 'Cancelled'
        if q[S] > 0: return 'ClosedSettled'
        return 'ClosedPartiallyFulfilled'
    if q[C] > 0: return 'PartiallyReceived'
    if q[T] + q[D] > 0: return 'InDelivery'
    if q[R] > 0 and q[U] > 0: return 'PartiallyReserved'
    return 'Reserved' if q[R] == sum(q[:4]) else 'AwaitingProcurement'


def move(q, *steps):
    q = list(q)
    for a, b, n in steps: q[a] -= n; q[b] += n
    return tuple(q)


def moves(q):
    for a, b in ((U, R), (R, T), (D, C), (D, S), (D, U), (U, S)):
        for n in range(1, q[a] + 1): yield move(q, (a, b, n))
    for n in range(1, q[D] + 1):                                   # reissue and allocate in the same transaction
        for k in range(1, q[U] + n + 1): yield move(q, (D, U, n), (U, R, k))
    for n in range(1, q[T] + 1):
        for bad in range(n + 1): yield move(q, (T, C, n - bad), (T, D, bad))
    for n in range(1, q[U] + q[R] + 1):
        u = min(n, q[U]); yield move(q, (U, X, u), (R, X, n - u))


code = {('Submitted', 'Rejected'), ('Submitted', 'Cancelled')}
for approved in range(1, 6):
    todo = [(approved - r, r, 0, 0, 0, 0, 0) for r in range(approved + 1)]; seen = set(todo)
    code |= {('Submitted', status(q, approved)) for q in todo}
    while todo:
        q = todo.pop()
        for p in moves(q):
            a, b = status(q, approved), status(p, approved)
            if a != b: code.add((a, b))
            if p not in seen: seen.add(p); todo.append(p)
figure = {e for e in re.findall(r'(\w+) --> (\w+)', open(sys.argv[1], encoding='utf-8').read())}
print(len(code), 'transitions in the contract,', len(figure), 'arrows between states in the figure')
print('drawn, but the contract cannot make it:', sorted(figure - code) or 'none')
print('possible, but not drawn:'); [print('  ', a, '->', b) for a, b in sorted(code - figure)] or print('   none')

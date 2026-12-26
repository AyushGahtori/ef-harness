# The check for contradictions, measured

Written by `node tools/plan-score/consistency-faults.mjs --write`. A planted fault counts as found when a new finding of the right kind, one that may start a repair, appears.

Found 97 of 136 planted faults.

| check | planted fault | planted | found |
| --- | --- | --- | --- |
| a | a check that only asks for the main area | 6 | 6 |
| a | a promised case no journey names | 6 | 6 |
| b | a user list that names the wrong feature | 8 | 8 |
| b | a status the address does not have | 6 | 6 |
| b | no limit in one place, a limit in another | 8 | 0 |
| c | an example without a required field | 5 | 5 |
| c | an example with a field the address does not have | 5 | 5 |
| d | a second form of one function | 8 | 5 |
| d | a handler not in the shared form | 2 | 2 |
| e | a change behind the sign-in with no rule | 5 | 5 |
| e | a table that records no sign-in rule | 2 | 2 |
| f | a promised test that no task has | 6 | 0 |
| f | a promised test of a file no task has | 6 | 6 |
| g | a second test runner | 8 | 0 |
| g | a library that is not in the stack | 8 | 0 |
| g | a second test runner, written as a command | 8 | 8 |
| g | a library that is not in the stack, imported | 8 | 8 |
| h | two results of one action | 5 | 5 |
| i | a use without its dependency | 6 | 6 |
| i | one file written by two tasks of a wave | 4 | 4 |
| j | one edge case copied over three tasks | 6 | 6 |
| k | a title cut off in the middle | 2 | 2 |
| l | a phone number stored under no personal data | 2 | 2 |
| m | two of a thing in the product plan, one in the design | 4 | 0 |
| m | a later item says others cannot reach the app | 2 | 0 |

What each plan gets before anything is planted:

| plan | findings that may start a repair | warnings |
| --- | --- | --- |
| correct plan (made for the test) | 0 | 0 |
| bakery plan with 19 known faults | 15 | 14 |

A fault told only in sentences (a tool named in prose, a limit, a promise, two counts) is at most a warning since it starts no repair, and counts as not found here. These faults were written by the same hand as the checks, so the rate says the checks do what they claim on these forms. It does not say how many faults of a new plan are found.

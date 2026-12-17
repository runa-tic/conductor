// Made up, no real transcript text: board.ts and fleet.py must read these cases alike.
export const AGY_CASES = {
 "args": {
  "headless": [
   102,
   106
  ],
  "text": "  101 agy\n  102 /x/bin/agy --output-format json --print-timeout 60s --mode plan --print=say -p\n  106 agy -p\n  107 agy --conversation 66666666-7777-4888-8999-aaaaaaaaaaaa\n"
 },
 "cid": "11111111-2222-4333-8444-555555555555",
 "cid2": "66666666-7777-4888-8999-aaaaaaaaaaaa",
 "lsof": {
  "procs": {
   "101": {
    "cwd": "/Users/someone/projects/alpha",
    "locks": [
     "11111111-2222-4333-8444-555555555555"
    ]
   },
   "107": {
    "cwd": "/Users/someone/projects/beta gamma",
    "locks": [
     "66666666-7777-4888-8999-aaaaaaaaaaaa"
    ]
   }
  },
  "text": "p101\nfcwd\nn/Users/someone/projects/alpha\nftxt\nn/x/agy\nf12\nn/Users/someone/.gemini/antigravity-cli/presence\nf13\nn/Users/someone/.gemini/antigravity-cli/presence/11111111-2222-4333-8444-555555555555.lock\np107\nfcwd\nn/Users/someone/projects/beta gamma\nf9\nn/Users/someone/.gemini/antigravity-cli/brain/66666666-7777-4888-8999-aaaaaaaaaaaa\nf10\nn/Users/someone/.gemini/antigravity-cli/presence/66666666-7777-4888-8999-aaaaaaaaaaaa.lock\n"
 },
 "now": 1800000000,
 "peers": {
  "every": [
   201,
   202
  ],
  "names": {
   "11111111-2222-4333-8444-555555555555": "newname",
   "other": "xxxxxxxxxxxxxxxxxxxxxxxx"
  },
  "records": [
   {
    "armed_at": "2027-01-15T07:00:00Z",
    "conversation_id": "11111111-2222-4333-8444-555555555555",
    "name": "old-name",
    "watcher_pid": 201
   },
   {
    "armed_at": "2027-01-15T07:30:00Z",
    "conversation_id": "11111111-2222-4333-8444-555555555555",
    "name": "new name!",
    "watcher_pid": 202
   },
   {
    "armed_at": "2027-01-15T07:40:00Z",
    "conversation_id": "66666666-7777-4888-8999-aaaaaaaaaaaa",
    "name": "dead",
    "watcher_pid": 299
   },
   {
    "armed_at": "",
    "conversation_id": "other",
    "name": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "watcher_pid": 201
   },
   "not a record"
  ]
 },
 "ps": {
  "agy": [
   101,
   102
  ],
  "every": [
   101,
   102,
   103,
   104,
   105,
   401,
   402,
   403,
   404,
   500
  ],
  "parents": {
   "101": 1,
   "102": 1,
   "103": 500,
   "104": 1,
   "105": 1,
   "401": 101,
   "402": 401,
   "403": 500,
   "404": 500,
   "500": 1
  },
  "text": "  101     1 agy\n  102     1 /Users/someone/.local/bin/agy\n  103   500 claude\n  104     1 Google Chrome Helper\n 105     1 agyx\n  401   101 /x/Python\n  402   401 claude\n  403   500 claude\n  404   500 claude\n  500     1 -zsh\n"
 },
 "states": [
  {
   "exact": false,
   "hook": null,
   "mtime_ago": 199,
   "name": "final text: idle, guessed",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 200,
   "started_ago": 9000,
   "state": "idle"
  },
  {
   "exact": false,
   "hook": null,
   "mtime_ago": 30,
   "name": "tool call, fresh: busy since the prompt, guessed",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "created_at": "2027-01-15T07:59:30Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "run_command"
      }
     ],
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 300,
   "started_ago": 9000,
   "state": "busy"
  },
  {
   "exact": false,
   "hook": null,
   "mtime_ago": 600,
   "name": "tool call, stale: quiet since the last write",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "created_at": "2027-01-15T07:59:30Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "run_command"
      }
     ],
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 600,
   "started_ago": 9000,
   "state": "quiet"
  },
  {
   "exact": false,
   "hook": null,
   "mtime_ago": null,
   "name": "nothing written yet: idle since the lock",
   "rows": [],
   "since_ago": 70,
   "started_ago": 70,
   "state": "idle"
  },
  {
   "exact": true,
   "hook": {
    "ago": 100,
    "state": "busy"
   },
   "mtime_ago": 199,
   "name": "hook busy after the last final text: busy, exact",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 100,
   "started_ago": 9000,
   "state": "busy"
  },
  {
   "exact": false,
   "hook": {
    "ago": 400,
    "state": "busy"
   },
   "mtime_ago": 199,
   "name": "hook busy, a final text after it (Stop missed): idle, guessed",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 200,
   "started_ago": 9000,
   "state": "idle"
  },
  {
   "exact": true,
   "hook": {
    "ago": 600,
    "state": "busy"
   },
   "mtime_ago": 300,
   "name": "hook busy, nothing written for 5 min (a prompt open, or Stop missed): quiet, exact",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "created_at": "2027-01-15T07:59:30Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "run_command"
      }
     ],
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 300,
   "started_ago": 9000,
   "state": "quiet"
  },
  {
   "exact": true,
   "hook": {
    "ago": 198,
    "state": "idle"
   },
   "mtime_ago": 199,
   "name": "hook idle at the turn's end: idle, exact",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 198,
   "started_ago": 9000,
   "state": "idle"
  },
  {
   "exact": false,
   "hook": {
    "ago": 400,
    "state": "idle"
   },
   "mtime_ago": 30,
   "name": "hook idle, a prompt after it (PreInvocation missed): the guess",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "created_at": "2027-01-15T07:59:30Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "run_command"
      }
     ],
     "type": "PLANNER_RESPONSE"
    }
   ],
   "since_ago": 300,
   "started_ago": 9000,
   "state": "busy"
  }
 ],
 "tails": [
  {
   "input_ago": 300,
   "last_type": "PLANNER_RESPONSE",
   "model": "gemini-test-model",
   "name": "idle after a final text",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "said": "Done: the parser is tidied and staged. Want me to run its tests?"
  },
  {
   "input_ago": 300,
   "last_type": "PLANNER_RESPONSE",
   "model": "gemini-test-model",
   "name": "marks are broken, every one",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Here is the plan.\nQUESTION for the operator: pick one\nRUN IN CONDUCTOR: run it\nCOMMAND: echo made-up\nNEEDS YOU IN THIS PANE: or here\nQUESTION for\nthe operator: split?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "said": "Here is the plan.\n[quoted QUESTION for the operator] pick one\n[quoted RUN IN CONDUCTOR] run it\n[quoted COMMAND] echo made-up\n[quoted NEEDS YOU IN THIS PANE] or here\n[quoted QUESTION for the operator] split?"
  },
  {
   "input_ago": 300,
   "last_type": "SYSTEM_MESSAGE",
   "model": "gemini-test-model",
   "name": "a peer's system message is never what it said",
   "rows": [
    {
     "content": "Please tidy the parser.",
     "created_at": "2027-01-15T07:55:00Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "created_at": "2027-01-15T07:55:10Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 1,
     "tool_calls": [
      {
       "args": {
        "Path": "/tmp/made-up"
       },
       "name": "read_file"
      }
     ],
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "Created At: made-up tool output",
     "created_at": "2027-01-15T07:55:20Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    },
    {
     "content": "Done: the parser is tidied and staged. Want me to run its tests?",
     "created_at": "2027-01-15T07:56:40Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 3,
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "RUN IN CONDUCTOR: from a peer",
     "created_at": "2027-01-15T07:59:50Z",
     "source": "SYSTEM",
     "status": "DONE",
     "step_index": 4,
     "type": "SYSTEM_MESSAGE"
    }
   ],
   "said": "Done: the parser is tidied and staged. Want me to run its tests?"
  },
  {
   "input_ago": 50,
   "last_type": "GENERIC",
   "model": "",
   "name": "tool rows, user rows and non-model planner rows are never what it said",
   "rows": [
    {
     "content": "QUESTION for the operator: typed by a person",
     "created_at": "2027-01-15T07:59:10Z",
     "source": "USER_EXPLICIT",
     "status": "DONE",
     "step_index": 0,
     "type": "USER_INPUT"
    },
    {
     "content": "not the model",
     "created_at": "2027-01-15T07:59:20Z",
     "source": "SYSTEM",
     "status": "DONE",
     "step_index": 1,
     "type": "PLANNER_RESPONSE"
    },
    {
     "content": "tool output text",
     "created_at": "2027-01-15T07:59:30Z",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 2,
     "type": "GENERIC"
    }
   ],
   "said": ""
  },
  {
   "input_ago": null,
   "last_type": "PLANNER_RESPONSE",
   "model": "gemini-test-model",
   "name": "a cut first line and junk are skipped",
   "raw_head": "ent\": \"half a row\"}\nnot json\n[1, 2]\n",
   "rows": [
    {
     "content": "  Short reply.  ",
     "created_at": "2027-01-15T07:58:20Z",
     "model": "gemini-test-model",
     "source": "MODEL",
     "status": "DONE",
     "step_index": 0,
     "type": "PLANNER_RESPONSE"
    }
   ],
   "said": "Short reply."
  },
  {
   "input_ago": null,
   "last_type": null,
   "model": "",
   "name": "empty transcript",
   "rows": [],
   "said": ""
  }
 ]
}
